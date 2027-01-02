import {
	AI_ERRORS,
	AI_HOSTS,
	AI_KINDS,
	AI_LANGUAGES,
	AI_MAX_TEXT_CHARS,
	AI_NOTICE_VERSION,
	AI_PROVENANCE_SCHEMA,
	AI_REMINDER_HOSTS,
	type AiEffort,
	type AiErrorCode,
	type AiKind,
	type AiOutcome,
	type AiProvenance,
	type AiRequest,
	type AiState,
	type AiUsage,
	aiBudgetShare,
	checkQuiz,
	checkReminder,
	type EntitlementAccount,
	type Feature,
	hasFeature,
	isSessionLanguage,
	limit,
	OPENROUTER_EU_API,
	PLAN_IDS,
	type PlanId,
	planSnapshot,
	QUIZ_MAX_TOKENS,
	type QuizAnswer,
	quizRequest,
	REMINDER_MAX_TOKENS,
	type ReminderAnswer,
	reminderRequest,
	THINKING_TOKENS,
} from "@speeedy/contracts";
import { clock, requireSession } from "./auth";
import {
	entitlementOf,
	entitlementSnapshot,
	PERIOD_GRACE_MS,
} from "./billing/entitlement";
import { monthlyPeriodKey, periodResetsAt } from "./billing/monthly-period";
import { readCapped, readJson } from "./body";
import { sendMail } from "./mail";
import { json, notFound } from "./respond";
import { refuseCrossSite } from "./same-site";
import { createServerEvents, type ServerEvents } from "./server-events";

/**
 * The AI service's settings. None is required: without OPENROUTER_API_KEY, or until the owner
 * writes `on` under the `ai` key in FLAGS_KV, every AI action answers `ai_unavailable` and the
 * rest of the Worker is unchanged.
 */
export type AiEnv = Env & {
	/** The OpenRouter key (ticket 114), a secret. */
	OPENROUTER_API_KEY?: string;
	/** The model requests name (ticket 119 picks it). */
	AI_MODEL?: string;
	/** Speeedy's AI spending limit for a calendar month, in US dollars (default 20). */
	AI_GLOBAL_BUDGET_USD?: string;
	/** The model's prices, in US dollars per million tokens, for the estimate made before a call. */
	AI_PROMPT_USD_PER_MILLION?: string;
	AI_COMPLETION_USD_PER_MILLION?: string;
	/** Catch me up's own model and prices. Each one left out is the shared one above. */
	AI_REMINDER_MODEL?: string;
	AI_REMINDER_PROMPT_USD_PER_MILLION?: string;
	AI_REMINDER_COMPLETION_USD_PER_MILLION?: string;
	/** `low` for a reminder model that must think before it answers; anything else is no thinking. */
	AI_REMINDER_EFFORT?: string;
	/** Who gets the 50%, 80% and 100% budget emails. */
	OWNER_EMAIL?: string;
};

/**
 * How long a request may wait for the model: each try, and both tries together. A second try
 * starts only with `minRetryMs` still left. Tests shorten these.
 */
export const aiTiming = { tryMs: 25_000, totalMs: 50_000, minRetryMs: 10_000 };

/** A request's slot outlives its longest wait by this much, then frees itself. */
const LEASE_MARGIN_MS = 20_000;
const MAX_IN_FLIGHT = 2;
const BURST_WINDOW_MS = 5 * 60 * 1000;
const BURST_MAX = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Rows older than this are cleared by the daily job: no period lasts that long. */
const KEEP_ROWS_MS = 90 * DAY_MS;
/** Room for the longest passage even if every character arrives escaped as `\uXXXX`. */
const MAX_BODY_BYTES = AI_MAX_TEXT_CHARS * 6 + 4096;
const MAX_ANSWER_BYTES = 256 * 1024;
/** The FLAGS_KV keys that switch AI on: `ai` plus each kind's own switch must say `on`. */
const SWITCH_KEY = "ai";
const KIND_SWITCH_KEY: Record<AiKind, string> = {
	quiz: "ai_quiz",
	reminder: "ai_reminder",
};
const AI_FEATURE: Record<AiKind, Feature> = {
	quiz: "aiReading",
	reminder: "aiCatchUp",
};
const DEFAULT_PLAN = planSnapshot(null).plan;
const PAID_PLANS = PLAN_IDS.filter((plan) => plan !== DEFAULT_PLAN);
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1214";
const DEFAULT_BUDGET_USD = 20;
const DEFAULT_PROMPT_USD_PER_MILLION = 0.18;
const DEFAULT_COMPLETION_USD_PER_MILLION = 0.72;
/** Tokens a chat request adds around its messages. */
const REQUEST_OVERHEAD_TOKENS = 50;

/** Prices in millionths of a dollar per token, which is dollars per million tokens. */
type Prices = { prompt: number; completion: number };

const positive = (value: string | undefined, fallback: number) => {
	const parsed = Number(value);
	return value && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const budgetCap = (env: AiEnv) =>
	Math.round(positive(env.AI_GLOBAL_BUDGET_USD, DEFAULT_BUDGET_USD) * 1e6);

/** The model one kind of action uses, how it thinks, and what it costs. */
type ModelSettings = { model: string; effort: AiEffort; prices: Prices };

function settingsOf(env: AiEnv, kind: AiKind): ModelSettings {
	const shared: ModelSettings = {
		model: env.AI_MODEL || DEFAULT_MODEL,
		effort: "none",
		prices: {
			prompt: positive(
				env.AI_PROMPT_USD_PER_MILLION,
				DEFAULT_PROMPT_USD_PER_MILLION,
			),
			completion: positive(
				env.AI_COMPLETION_USD_PER_MILLION,
				DEFAULT_COMPLETION_USD_PER_MILLION,
			),
		},
	};
	if (kind !== "reminder") return shared;
	return {
		model: env.AI_REMINDER_MODEL || shared.model,
		effort: env.AI_REMINDER_EFFORT === "low" ? "low" : "none",
		prices: {
			prompt: positive(
				env.AI_REMINDER_PROMPT_USD_PER_MILLION,
				shared.prices.prompt,
			),
			completion: positive(
				env.AI_REMINDER_COMPLETION_USD_PER_MILLION,
				shared.prices.completion,
			),
		},
	};
}

/** The most a request can cost, in millionths of a dollar, before the model answers. */
function estimateOf(
	encoded: Uint8Array,
	maxTokens: number,
	prices: Prices,
): number {
	// Byte fallback can take one token per UTF-8 byte. Include the entire
	// serialized request (instructions, schema and escapes) plus chat framing.
	return Math.ceil(
		(encoded.byteLength + REQUEST_OVERHEAD_TOKENS) * prices.prompt +
			maxTokens * prices.completion,
	);
}

/** What the smallest request costs: with less than this left, AI is paused. */
function smallestEstimate(
	env: AiEnv,
	account?: EntitlementAccount,
	kind?: AiKind,
): number {
	const quiz = settingsOf(env, "quiz");
	const quizMin = Math.ceil(QUIZ_MAX_TOKENS * quiz.prices.completion);
	if (kind === "quiz") return quizMin;
	const reminder = settingsOf(env, "reminder");
	const thinking = reminder.effort === "low" ? THINKING_TOKENS : 0;
	const reminderMin = Math.ceil(
		(REMINDER_MAX_TOKENS + thinking) * reminder.prices.completion,
	);
	if (kind === "reminder") return reminderMin;
	if (account !== undefined && !hasFeature(account, "aiCatchUp"))
		return quizMin;
	return Math.min(quizMin, reminderMin);
}

const calendarMonth = (now: number) => new Date(now).toISOString().slice(0, 7);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** What a call really cost, from OpenRouter's answer, or the estimate when it does not say. */
function costOf(usage: unknown, prices: Prices, estimate: number): number {
	if (!isRecord(usage)) return estimate;
	const { cost, prompt_tokens, completion_tokens } = usage;
	if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0)
		return Math.round(cost * 1e6);
	if (
		typeof prompt_tokens === "number" &&
		typeof completion_tokens === "number" &&
		prompt_tokens >= 0 &&
		completion_tokens >= 0
	) {
		const counted =
			prompt_tokens * prices.prompt + completion_tokens * prices.completion;
		if (Number.isFinite(counted)) return Math.ceil(counted);
	}
	return estimate;
}

/** The answer for a refusal or failure: its code only, never a message, text or cause. */
const refuse = (code: AiErrorCode) => json(AI_ERRORS[code], { error: code });

async function kvOn(env: AiEnv, key: string): Promise<boolean> {
	try {
		const value = await env.FLAGS_KV.get(key);
		return value?.trim().toLowerCase() === "on";
	} catch {
		return false;
	}
}

export async function aiSwitchedOn(
	env: AiEnv,
	kind?: AiKind,
): Promise<boolean> {
	if (!env.OPENROUTER_API_KEY) return false;
	if (!(await kvOn(env, SWITCH_KEY))) return false;
	if (kind) return kvOn(env, KIND_SWITCH_KEY[kind]);
	const [quiz, reminder] = await Promise.all([
		kvOn(env, KIND_SWITCH_KEY.quiz),
		kvOn(env, KIND_SWITCH_KEY.reminder),
	]);
	return quiz || reminder;
}

async function totalBudgetPaused(env: AiEnv, now: number): Promise<boolean> {
	const row = await env.DB.prepare(
		"SELECT used_microdollars FROM ai_global_budget WHERE month = ?1",
	)
		.bind(calendarMonth(now))
		.first<{ used_microdollars: number }>();
	return (row?.used_microdollars ?? 0) + smallestEstimate(env) > budgetCap(env);
}

async function stateOf(
	env: AiEnv,
	account: EntitlementAccount,
	now: number,
	kind?: AiKind,
): Promise<AiState> {
	if (kind) {
		if (!(await aiSwitchedOn(env, kind))) return "off";
	} else {
		const quizOn =
			hasFeature(account, "aiReading") && (await aiSwitchedOn(env, "quiz"));
		const reminderOn =
			hasFeature(account, "aiCatchUp") && (await aiSwitchedOn(env, "reminder"));
		if (!quizOn && !reminderOn) return "off";
	}
	const row = await env.DB.prepare(
		"SELECT used_microdollars, free_used_microdollars FROM ai_global_budget WHERE month = ?1",
	)
		.bind(calendarMonth(now))
		.first<{ used_microdollars: number; free_used_microdollars: number }>();
	const used = row?.used_microdollars ?? 0;
	const freeUsed = row?.free_used_microdollars ?? 0;
	const cap = budgetCap(env);
	const share = aiBudgetShare(account);
	const minCost = smallestEstimate(env, account, kind);
	if (used + minCost > cap) return "paused";
	if (share < 1 && freeUsed + minCost > Math.floor(cap * share))
		return "paused";
	return "on";
}

type UsageWindow =
	| {
			period: "day";
			limit: number;
			key: string;
			start: number;
			end: number;
			resetsAt: number;
	  }
	| {
			period: "month";
			limit: number;
			key: string;
			resetsAt: number | null;
	  };

function windowFor(
	periodEnd: number | null,
	account: EntitlementAccount,
	now: number,
): UsageWindow {
	const daily = limit(account, "aiActionsPerDay");
	if (daily > 0) {
		const start = Math.floor(now / DAY_MS) * DAY_MS;
		const end = start + DAY_MS;
		return {
			period: "day",
			limit: daily,
			key: `day:${new Date(now).toISOString().slice(0, 10)}`,
			start,
			end,
			resetsAt: end,
		};
	}
	const key = monthlyPeriodKey(periodEnd, now);
	return {
		period: "month",
		limit: limit(account, "aiActionsPerMonth"),
		key,
		resetsAt: periodResetsAt(key, now),
	};
}

/** An action counts while it is used, or pending with its lease still running. */
const COUNTS = `(state = 'used' OR (state = 'pending' AND lease_until > ?3))`;

/** Reads the Account's 18+ confirmation and current-notice AI permission for `kind`. */
async function readAgeAndPermission(
	env: AiEnv,
	accountId: string,
	kind: AiKind,
): Promise<{
	adult: boolean;
	permission: boolean;
	permissionRevision: number;
}> {
	const row = await env.DB.prepare(
		`SELECT a.adult_at, p.state, p.notice_version, p.revision
		 FROM auth_accounts a
		 LEFT JOIN ai_permissions p ON p.account_id = a.id AND p.kind = ?2
		 WHERE a.id = ?1`,
	)
		.bind(accountId, kind)
		.first<{
			adult_at: number | null;
			state: string | null;
			notice_version: string | null;
			revision: number | null;
		}>();
	return {
		adult: row !== null && row.adult_at !== null,
		permission:
			row?.state === "granted" &&
			row.notice_version === AI_NOTICE_VERSION[kind],
		permissionRevision: row?.revision ?? 0,
	};
}

async function checkAgeAndPermission(
	env: AiEnv,
	accountId: string,
	kind: AiKind,
): Promise<"adult_required" | "ai_consent_required" | null> {
	const { adult, permission } = await readAgeAndPermission(
		env,
		accountId,
		kind,
	);
	if (!adult) return "adult_required";
	if (!permission) return "ai_consent_required";
	return null;
}

async function usageFor(
	env: AiEnv,
	accountId: string,
	kind?: AiKind,
): Promise<AiUsage> {
	const { entitlement, periodEnd, now } = await entitlementSnapshot(
		env,
		accountId,
	);
	const account = entitlement ? { entitlement } : null;
	const win = windowFor(periodEnd, account, now);
	const [row, state, gate] = await Promise.all([
		win.period === "day"
			? env.DB.prepare(
					`SELECT COUNT(*) AS used FROM ai_actions
					 WHERE account_id = ?1 AND created_at >= ?2 AND created_at < ?4 AND ${COUNTS}`,
				)
					.bind(accountId, win.start, now, win.end)
					.first<{ used: number }>()
			: env.DB.prepare(
					`SELECT COUNT(*) AS used FROM ai_actions
					 WHERE account_id = ?1 AND period_key = ?2 AND ${COUNTS}`,
				)
					.bind(accountId, win.key, now)
					.first<{ used: number }>(),
		stateOf(env, account, now, kind),
		readAgeAndPermission(env, accountId, kind ?? "quiz"),
	]);
	return {
		used: row?.used ?? 0,
		limit: win.limit,
		period: win.period,
		resetsAt: win.resetsAt,
		state,
		accountId,
		adult: gate.adult,
		permission: gate.permission,
		permissionRevision: gate.permissionRevision,
	};
}

async function notifyBudget(
	env: AiEnv,
	month: string,
	cap: number,
	now: number,
	paused = false,
): Promise<void> {
	const to = env.OWNER_EMAIL || env.MAIL_FROM;
	if (!to) return;
	const row = await env.DB.prepare(
		"SELECT used_microdollars, notified_50_at, notified_80_at, notified_100_at FROM ai_global_budget WHERE month = ?1",
	)
		.bind(month)
		.first<{
			used_microdollars: number;
			notified_50_at: number | null;
			notified_80_at: number | null;
			notified_100_at: number | null;
		}>();
	if (!row) return;
	const ratio = row.used_microdollars / cap;
	const dollars = (micro: number) => `$${(micro / 1e6).toFixed(2)}`;
	const checks: [
		boolean,
		"notified_50_at" | "notified_80_at" | "notified_100_at",
		string,
	][] = [
		[paused || ratio >= 1, "notified_100_at", "100%: AI paused"],
		[ratio >= 0.8, "notified_80_at", "80%"],
		[ratio >= 0.5, "notified_50_at", "50%"],
	];
	for (const [reached, column, label] of checks) {
		if (!reached || row[column] !== null) continue;
		// Claimed before sending, so two requests at once cannot both send it.
		const claimed = await env.DB.prepare(
			`UPDATE ai_global_budget SET ${column} = ?2 WHERE month = ?1 AND ${column} IS NULL`,
		)
			.bind(month, now)
			.run();
		if ((claimed.meta.changes ?? 0) !== 1) continue;
		const sent = await sendMail(env, {
			to,
			subject: `Speeedy AI global budget reached ${label} (${month})`,
			text: [
				`AI spending for ${month} reached ${dollars(row.used_microdollars)} of ${dollars(cap)}.`,
				column === "notified_100_at"
					? "New AI requests are paused until the next calendar month, or until AI_GLOBAL_BUDGET_USD is raised."
					: "No action needed unless spending keeps climbing.",
			].join("\n"),
		});
		if (!sent)
			await env.DB.prepare(
				`UPDATE ai_global_budget SET ${column} = NULL WHERE month = ?1 AND ${column} = ?2`,
			)
				.bind(month, now)
				.run();
	}
}

/** Sets aside `estimate` of this month's budget (and its shared cap if any), in one statement. */
async function reserveBudget(
	env: AiEnv,
	month: string,
	estimate: number,
	cap: number,
	shareCap: number | null,
): Promise<boolean> {
	const [, reserved] = await env.DB.batch([
		env.DB.prepare(
			"INSERT OR IGNORE INTO ai_global_budget (month, used_microdollars, free_used_microdollars) VALUES (?1, 0, 0)",
		).bind(month),
		shareCap !== null
			? env.DB.prepare(
					`UPDATE ai_global_budget
					 SET used_microdollars = used_microdollars + ?2,
					     free_used_microdollars = free_used_microdollars + ?2
					 WHERE month = ?1
					   AND used_microdollars + ?2 <= ?3
					   AND free_used_microdollars + ?2 <= ?4`,
				).bind(month, estimate, cap, shareCap)
			: env.DB.prepare(
					`UPDATE ai_global_budget
					 SET used_microdollars = used_microdollars + ?2
					 WHERE month = ?1 AND used_microdollars + ?2 <= ?3`,
				).bind(month, estimate, cap),
	]);
	return (reserved?.meta.changes ?? 0) === 1;
}

/** Adjusts this month's budget (and free share when `shared`) by `delta`, floored at zero. */
async function adjustBudget(
	env: AiEnv,
	month: string,
	delta: number,
	shared: boolean,
): Promise<void> {
	if (delta === 0) return;
	await (shared
		? env.DB.prepare(
				`UPDATE ai_global_budget
				 SET used_microdollars = MAX(0, used_microdollars + ?2),
				     free_used_microdollars = MAX(0, free_used_microdollars + ?2)
				 WHERE month = ?1`,
			)
		: env.DB.prepare(
				"UPDATE ai_global_budget SET used_microdollars = MAX(0, used_microdollars + ?2) WHERE month = ?1",
			)
	)
		.bind(month, delta)
		.run();
}

/** Replaces an estimate with what the call really cost. */
async function settleBudget(
	env: AiEnv,
	month: string,
	delta: number,
	cap: number,
	shared: boolean,
	now: number,
): Promise<void> {
	await adjustBudget(env, month, delta, shared);
	await notifyBudget(env, month, cap, now);
}

/**
 * An action that was or may yet be given back: refunded, or pending with its lease running.
 * An Account gets at most its period limit of these in a period, so failures it can cause
 * on purpose cannot drain the global budget.
 */
const GIVEN_BACK = `(state = 'refunded' OR (state = 'pending' AND lease_until > ?3))`;

type EntitlementSnapshot = Awaited<ReturnType<typeof entitlementSnapshot>>;

type ReserveResult =
	| { ok: true; id: string; account: EntitlementAccount; plan: PlanId }
	| { ok: false; retry: EntitlementSnapshot }
	| {
			ok: false;
			refused: AiErrorCode;
			outcome?: AiOutcome;
			resetsAt?: number | null;
	  };

/**
 * Takes one action, one of the Account's two slots, room in its burst limit and room in its
 * actions given back, while verifying the current plan rights, 18+ confirmation and
 * current-notice permission in one atomic SQL statement. Takes `created_at` and `lease_until`
 * from the clock at the moment of reservation so no `await` can open a gap.
 */
async function reserveAction(
	env: AiEnv,
	accountId: string,
	snapshot: EntitlementSnapshot,
	kind: AiKind,
): Promise<ReserveResult> {
	const account: EntitlementAccount = snapshot.entitlement
		? { entitlement: snapshot.entitlement }
		: null;
	const plan = planSnapshot(account).plan;
	const now = clock.now();
	const win = windowFor(snapshot.periodEnd, account, now);
	const id = crypto.randomUUID();
	const isPaid = plan !== DEFAULT_PLAN;
	const inPeriod =
		win.period === "day"
			? "created_at >= ?13 AND created_at < ?14"
			: "period_key = ?2";
	const periodBindings = win.period === "day" ? [win.start, win.end] : [];
	const nextParam = 13 + periodBindings.length;
	const planSql = isPaid
		? `EXISTS (
		     SELECT 1 FROM billing_entitlements e
		     WHERE e.account_id = ?1
		       AND e.plan = ?${nextParam}
		       AND e.status = 'active'
		       AND e.period_end IS ?${nextParam + 1}
		       AND (e.period_end IS NULL OR e.period_end + ?12 > ?3)
		   )`
		: PAID_PLANS.length > 0
			? `NOT EXISTS (
			     SELECT 1 FROM billing_entitlements e
			     WHERE e.account_id = ?1
			       AND e.status = 'active'
			       AND e.plan IN (${PAID_PLANS.map((_, i) => `?${nextParam + i}`).join(", ")})
			       AND (e.period_end IS NULL OR e.period_end + ?12 > ?3)
			   )`
			: "1 = 1";
	const planBindings: (string | number | null)[] = isPaid
		? [plan, snapshot.periodEnd]
		: [...PAID_PLANS];
	const inserted = await env.DB.prepare(
		`INSERT INTO ai_actions (id, account_id, kind, period_key, state, created_at, lease_until)
		 SELECT ?4, ?1, ?5, ?2, 'pending', ?3, ?6
		 WHERE ${planSql}
		   AND EXISTS (
		     SELECT 1 FROM auth_accounts a
		     WHERE a.id = ?1 AND a.adult_at IS NOT NULL
		   )
		   AND EXISTS (
		     SELECT 1 FROM ai_permissions p
		     WHERE p.account_id = ?1
		       AND p.kind = ?5
		       AND p.state = 'granted'
		       AND p.notice_version = ?11
		   )
		   AND (SELECT COUNT(*) FROM ai_actions
		        WHERE account_id = ?1 AND ${inPeriod} AND ${COUNTS}) < ?7
		   AND (SELECT COUNT(*) FROM ai_actions
		        WHERE account_id = ?1 AND ${inPeriod} AND ${GIVEN_BACK}) < ?7
		   AND (SELECT COUNT(*) FROM ai_actions
		        WHERE account_id = ?1 AND state = 'pending' AND lease_until > ?3) < ?8
		   AND (SELECT COUNT(*) FROM ai_actions
		        WHERE account_id = ?1 AND created_at > ?3 - ?9) < ?10`,
	)
		.bind(
			accountId,
			win.key,
			now,
			id,
			kind,
			now + aiTiming.totalMs + LEASE_MARGIN_MS,
			win.limit,
			MAX_IN_FLIGHT,
			BURST_WINDOW_MS,
			BURST_MAX,
			AI_NOTICE_VERSION[kind],
			PERIOD_GRACE_MS,
			...periodBindings,
			...planBindings,
		)
		.run();
	if ((inserted.meta.changes ?? 0) === 1)
		return { ok: true, id, account, plan };

	const after = await entitlementSnapshot(env, accountId);
	const afterAccount: EntitlementAccount = after.entitlement
		? { entitlement: after.entitlement }
		: null;
	if (!hasFeature(afterAccount, AI_FEATURE[kind]))
		return { ok: false, refused: "plus_required" };
	const afterPlan = planSnapshot(afterAccount).plan;
	if (
		afterPlan !== plan ||
		(afterPlan !== DEFAULT_PLAN && after.periodEnd !== snapshot.periodEnd)
	)
		return { ok: false, retry: after };

	const gateRefusal = await checkAgeAndPermission(env, accountId, kind);
	if (gateRefusal) return { ok: false, refused: gateRefusal };

	// Pending work can still succeed. Only actual refunds justify telling
	// the reader to wait for the next period.
	const diagPeriod =
		win.period === "day"
			? "created_at >= ?2 AND created_at < ?4"
			: "period_key = ?2";
	const counts = await env.DB.prepare(
		`SELECT COUNT(*) FILTER (WHERE ${diagPeriod} AND ${COUNTS}) AS used,
		        COUNT(*) FILTER (WHERE ${diagPeriod} AND state = 'refunded') AS refunded,
		        COUNT(*) FILTER (WHERE ${diagPeriod} AND ${GIVEN_BACK}) AS given_back,
		        COUNT(*) FILTER (WHERE state = 'pending' AND lease_until > ?3) AS running
		 FROM ai_actions WHERE account_id = ?1`,
	)
		.bind(
			...(win.period === "day"
				? [accountId, win.start, now, win.end]
				: [accountId, win.key, now]),
		)
		.first<{
			used: number;
			refunded: number;
			given_back: number;
			running: number;
		}>();
	if ((counts?.used ?? 0) >= win.limit)
		return {
			ok: false,
			refused: "ai_limit_reached",
			outcome: "quota_exceeded",
		};
	if ((counts?.refunded ?? 0) >= win.limit)
		return {
			ok: false,
			refused: "ai_failure_limit",
			outcome: "quota_exceeded",
			resetsAt: win.resetsAt,
		};
	if (
		(counts?.given_back ?? 0) >= win.limit ||
		(counts?.running ?? 0) >= MAX_IN_FLIGHT
	)
		return {
			ok: false,
			refused: "too_many_in_flight",
			outcome: "too_many_in_flight",
		};
	return { ok: false, refused: "rate_limited", outcome: "rate_limited" };
}

/** An action that is settled once: used, or given back. */
function heldAction(env: AiEnv, id: string) {
	let settled = false;
	return {
		get settled() {
			return settled;
		},
		async use() {
			if (settled) return false;
			const used = await env.DB.prepare(
				"UPDATE ai_actions SET state = 'used' WHERE id = ?1 AND state = 'pending' AND lease_until > ?2",
			)
				.bind(id, clock.now())
				.run();
			// The first use also fires the Account retention trigger.
			settled = used.meta.changes > 0;
			return settled;
		},
		/**
		 * Gives the action and its slot back. Once something was sent the row stays, as
		 * `refunded`, in the burst limit; otherwise it goes. If this write fails, the lease
		 * runs out and gives the action back all the same.
		 */
		async giveBack(sent: boolean) {
			if (settled) return;
			settled = true;
			await env.DB.prepare(
				sent
					? "UPDATE ai_actions SET state = 'refunded' WHERE id = ?1 AND state = 'pending'"
					: "DELETE FROM ai_actions WHERE id = ?1 AND state = 'pending'",
			)
				.bind(id)
				.run();
		},
	};
}

type Try =
	| { type: "answer"; content: unknown; cost: number }
	| { type: "failed" | "timeout" | "cancelled"; cost: number };

/**
 * One call to OpenRouter's EU address. Nothing it answers is logged or passed on: an error's
 * body is never read, and a thrown error's message is dropped.
 */
async function callModel(
	env: AiEnv,
	body: Uint8Array,
	waitMs: number,
	reader: AbortSignal,
	prices: Prices,
	estimate: number,
): Promise<Try> {
	const timeout = AbortSignal.timeout(waitMs);
	try {
		const response = await fetch(`${OPENROUTER_EU_API}/chat/completions`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
				"content-type": "application/json",
			},
			body,
			signal: AbortSignal.any([reader, timeout]),
			// A redirect could lead out of the EU route: it fails instead.
			redirect: "manual",
		});
		if (!response.ok) {
			await response.body?.cancel();
			// OpenRouter charges nothing for a request it refused.
			return { type: "failed", cost: 0 };
		}
		const text = await readCapped(response, MAX_ANSWER_BYTES);
		let parsed: unknown;
		try {
			parsed = text === null ? undefined : JSON.parse(text);
		} catch {
			parsed = undefined;
		}
		const answer = isRecord(parsed) ? parsed : {};
		const choice = Array.isArray(answer.choices) ? answer.choices[0] : null;
		const message = isRecord(choice) ? choice.message : null;
		return {
			type: "answer",
			content: isRecord(message) ? message.content : undefined,
			cost: costOf(answer.usage, prices, estimate),
		};
	} catch {
		// The model may have worked before the line went: its estimate stays spent.
		if (reader.aborted) return { type: "cancelled", cost: estimate };
		if (timeout.aborted) return { type: "timeout", cost: estimate };
		return { type: "failed", cost: estimate };
	}
}

/** What one kind of AI action sends and how its answer is judged. */
type Task<Answer> = {
	kind: AiKind;
	request: AiRequest;
	prices: Prices;
	/** The answer the reader may see, or null when it fails the rules. */
	check(content: string): Answer | null;
};

type Signed = NonNullable<Awaited<ReturnType<typeof requireSession>>>;

/**
 * Reserves, calls the model at most twice, settles: the order the Server Voices use. The
 * reader's action is used only when they get an answer; it is given back exactly once on any
 * other ending, and money the model really cost stays in the budget.
 */
async function runTask<Answer>(
	env: AiEnv,
	events: ServerEvents,
	signedIn: Signed,
	reader: AbortSignal,
	task: Task<Answer>,
): Promise<Response> {
	// Admission may have waited on the limiter or the request body. Plan rights, age,
	// permission and slot are verified together inside `reserveAction`'s single INSERT.
	const accountId = signedIn.account.id;
	let snapshot = await entitlementSnapshot(env, accountId);
	let reserved: Extract<ReserveResult, { ok: true }> | null = null;
	for (let tries = 0; tries < 3; tries++) {
		const account: EntitlementAccount = snapshot.entitlement
			? { entitlement: snapshot.entitlement }
			: null;
		if (!hasFeature(account, AI_FEATURE[task.kind]))
			return refuse("plus_required");
		const attempt = await reserveAction(env, accountId, snapshot, task.kind);
		if (attempt.ok) {
			reserved = attempt;
			break;
		}
		if ("retry" in attempt) {
			snapshot = attempt.retry;
			continue;
		}
		if (attempt.outcome)
			events.capture("ai_action", {
				kind: task.kind,
				plan: planSnapshot(account).plan,
				outcome: attempt.outcome,
			});
		if (attempt.refused === "ai_failure_limit")
			return json(AI_ERRORS[attempt.refused], {
				error: attempt.refused,
				resetsAt: attempt.resetsAt ?? null,
			});
		return refuse(attempt.refused);
	}
	if (!reserved) return refuse("rate_limited");
	const { account, plan } = reserved;
	const capture = (outcome: AiOutcome) =>
		events.capture("ai_action", { kind: task.kind, plan, outcome });

	const action = heldAction(env, reserved.id);
	const cap = budgetCap(env);
	const share = aiBudgetShare(account);
	const shareCap = share < 1 ? Math.floor(cap * share) : null;
	const { prices } = task;
	const encoded = new TextEncoder().encode(JSON.stringify(task.request));
	const estimate = estimateOf(encoded, task.request.max_tokens, prices);
	const started = Date.now();
	let sent = false;
	let heldBudget: { month: string; estimate: number; shared: boolean } | null =
		null;
	try {
		for (let attempt = 1; attempt <= 2; attempt++) {
			if (attempt > 1) {
				if (!(await aiSwitchedOn(env, task.kind))) {
					await action.giveBack(sent);
					capture("disabled");
					return refuse("ai_unavailable");
				}
			}
			const left = aiTiming.totalMs - (Date.now() - started);
			if (attempt > 1 && left < aiTiming.minRetryMs) break;
			const attemptAt = clock.now();
			const month = calendarMonth(attemptAt);
			if (!(await reserveBudget(env, month, estimate, cap, shareCap))) {
				await action.giveBack(sent);
				// One large request or a free-half pause can miss while Plus still fits:
				// only a full-budget pause sends the 100% email.
				await notifyBudget(
					env,
					month,
					cap,
					attemptAt,
					await totalBudgetPaused(env, attemptAt),
				);
				capture("budget_paused");
				return refuse("ai_budget_paused");
			}
			heldBudget = { month, estimate, shared: shareCap !== null };
			// Last awaited check before each provider call: stops a withdrawal confirmed
			// before this read and releases the unused estimate (a withdrawal arriving
			// after this read starts the call is accepted, with no lock).
			const sendRefusal = await checkAgeAndPermission(
				env,
				accountId,
				task.kind,
			);
			if (sendRefusal) {
				try {
					await adjustBudget(env, month, -estimate, shareCap !== null);
					heldBudget = null;
				} catch {
					// Leave `heldBudget` set so `finally` tries releasing once more.
				}
				await action.giveBack(sent);
				return refuse(sendRefusal);
			}
			heldBudget = null;
			sent = true;
			const tried = await callModel(
				env,
				encoded,
				Math.min(aiTiming.tryMs, left),
				reader,
				prices,
				estimate,
			);
			await settleBudget(
				env,
				month,
				tried.cost - estimate,
				cap,
				shareCap !== null,
				attemptAt,
			);
			const answer =
				tried.type === "answer" && typeof tried.content === "string"
					? task.check(tried.content)
					: null;
			if (reader.aborted || tried.type === "cancelled") {
				await action.giveBack(true);
				capture("cancelled");
				return json(499, { error: "cancelled" });
			}
			if (tried.type === "timeout") {
				await action.giveBack(true);
				capture("timeout");
				return refuse("ai_timeout");
			}
			if (tried.type === "failed") {
				await action.giveBack(true);
				capture("upstream_error");
				return refuse("ai_failed");
			}
			if (answer !== null) {
				// Read first: a failure here gives the action back. The count already holds this
				// action, as its lease is running. Success is reported last.
				const usage = await usageFor(env, accountId, task.kind);
				if (!(await action.use())) {
					capture("timeout");
					return refuse("ai_timeout");
				}
				const provenance: AiProvenance = {
					schema: AI_PROVENANCE_SCHEMA,
					aiGenerated: true,
					kind: task.kind,
					generator: "speeedy",
					model: task.request.model,
					generatedAt: new Date(attemptAt).toISOString(),
					generatedFields:
						task.kind === "quiz"
							? ["questions.q", "questions.options"]
							: ["reminder"],
					quotedFields: task.kind === "quiz" ? ["questions.evidence"] : [],
				};
				const response = json(
					200,
					{ ...answer, provenance, usage },
					{ "set-cookie": signedIn.cookie },
				);
				response.headers.set("x-content-type-options", "nosniff");
				capture("ok");
				return response;
			}
		}
		await action.giveBack(sent);
		capture("bad_answer");
		return refuse("ai_failed");
	} finally {
		if (heldBudget) {
			const releasing = heldBudget;
			heldBudget = null;
			await adjustBudget(
				env,
				releasing.month,
				-releasing.estimate,
				releasing.shared,
			).catch(() => {});
		}
		if (!action.settled) await action.giveBack(sent).catch(() => {});
	}
}

const quizTask = (
	{ model, effort, prices }: ModelSettings,
	passage: string,
	language: string,
): Task<Omit<QuizAnswer, "usage" | "provenance">> => ({
	kind: "quiz",
	request: quizRequest({ model, passage, language, effort }),
	prices,
	check(content) {
		const checked = checkQuiz(content, passage);
		return checked.ok ? { questions: checked.questions } : null;
	},
});

/**
 * `POST /api/ai/quiz` or `POST /api/ai/reminder` with `{ passage, language }`. Guards in order:
 * same-site, signed in, feature on plan (Quiz me on free + Plus, Catch me up on Plus only),
 * per-kind server switch, short per-address rate limit, size, then the reservations.
 */
async function generate(
	kind: AiKind,
	request: Request,
	env: AiEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const refused = refuseCrossSite(request);
	if (refused) return refused;
	const signedIn = await requireSession(request);
	if (!signedIn) return refuse("signed_out");

	const events = createServerEvents(env, ctx);
	const now = clock.now();
	const entitlement = await entitlementOf(env, signedIn.account.id, now);
	const account = entitlement ? { entitlement } : null;
	const plan = planSnapshot(account).plan;
	const capture = (outcome: AiOutcome) =>
		events.capture("ai_action", { kind, plan, outcome });
	if (!hasFeature(account, AI_FEATURE[kind])) return refuse("plus_required");
	if (!(await aiSwitchedOn(env, kind))) {
		capture("disabled");
		return refuse("ai_unavailable");
	}
	const gateRefusal = await checkAgeAndPermission(
		env,
		signedIn.account.id,
		kind,
	);
	if (gateRefusal) return refuse(gateRefusal);
	// Short per-address limit: the IP is the limiter's key only and is never stored or forwarded.
	const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
	if (!(await env.AI_LIMITER.limit({ key: ip })).success) {
		capture("rate_limited");
		return refuse("rate_limited");
	}

	const text = await readCapped(request, MAX_BODY_BYTES);
	if (text === null) {
		capture("bad_request");
		return refuse("text_too_long");
	}
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		body = undefined;
	}
	const passage = isRecord(body) ? body.passage : undefined;
	const language = isRecord(body) ? body.language : undefined;
	if (typeof passage === "string" && passage.length > AI_MAX_TEXT_CHARS) {
		capture("bad_request");
		return refuse("text_too_long");
	}
	if (
		typeof passage !== "string" ||
		passage.trim() === "" ||
		!isSessionLanguage(language)
	) {
		capture("bad_request");
		return refuse("bad_request");
	}
	if (!(AI_LANGUAGES as readonly string[]).includes(language)) {
		capture("bad_request");
		return refuse("language_unsupported");
	}

	const settings = settingsOf(env, kind);
	const task: Task<
		| Omit<QuizAnswer, "usage" | "provenance">
		| Omit<ReminderAnswer, "usage" | "provenance">
	> =
		kind === "quiz"
			? quizTask(settings, passage, language)
			: {
					kind,
					request: reminderRequest({
						model: settings.model,
						passage,
						language,
						effort: settings.effort,
					}),
					prices: settings.prices,
					check: (content) => checkReminder(content, passage),
				};
	// Only the hosts cleared for this kind (Doubleword for Quiz me; Catch me up stays off).
	task.request = {
		...task.request,
		provider: {
			...task.request.provider,
			only: kind === "quiz" ? AI_HOSTS : AI_REMINDER_HOSTS,
		},
	};
	return runTask(env, events, signedIn, request.signal, task);
}

/**
 * `POST /api/ai/permission`: records or withdraws per-Account, per-feature permission to
 * send passages to the AI service (never any passage). Also accepts `adult: true` so an
 * existing Account without an 18+ tick can confirm once where it first matters.
 */
async function setPermission(request: Request, env: AiEnv): Promise<Response> {
	const refused = refuseCrossSite(request);
	if (refused) return refused;
	const signedIn = await requireSession(request);
	if (!signedIn) return refuse("signed_out");
	const body = (await readJson(request, 1024)) as
		| {
				kind?: unknown;
				state?: unknown;
				noticeVersion?: unknown;
				accountId?: unknown;
				revision?: unknown;
				adult?: unknown;
		  }
		| undefined;
	const state = body?.state;
	const now = clock.now();
	const accountId = signedIn.account.id;
	if (state === "withdrawn") {
		// A withdrawal always wins and needs no revision; it raises the revision (or creates
		// a row at revision 1) so any in-flight grant for an earlier revision is rejected.
		const withdrawSql = `INSERT INTO ai_permissions (account_id, kind, state, notice_version, changed_at, revision)
			 VALUES (?1, ?2, 'withdrawn', '', ?3, 1)
			 ON CONFLICT (account_id, kind) DO UPDATE SET
			   state = 'withdrawn',
			   changed_at = excluded.changed_at,
			   revision = ai_permissions.revision + 1`;
		const rawKind = body?.kind;
		if (rawKind === undefined || rawKind === "all") {
			await env.DB.batch(
				AI_KINDS.map((each) =>
					env.DB.prepare(withdrawSql).bind(accountId, each, now),
				),
			);
			return json(
				200,
				{ ok: true, state: "withdrawn", changedAt: now },
				{ "set-cookie": signedIn.cookie },
			);
		}
		const kind = AI_KINDS.find((each) => each === rawKind);
		if (!kind) return refuse("bad_request");
		const updated = await env.DB.prepare(`${withdrawSql} RETURNING revision`)
			.bind(accountId, kind, now)
			.first<{ revision: number }>();
		return json(
			200,
			{
				ok: true,
				kind,
				state: "withdrawn",
				changedAt: now,
				revision: updated?.revision ?? 1,
			},
			{ "set-cookie": signedIn.cookie },
		);
	}
	if (state !== "granted") return refuse("bad_request");
	const kind = AI_KINDS.find((each) => each === body?.kind);
	const noticeVersion = body?.noticeVersion;
	const targetAccountId = body?.accountId;
	const revision = body?.revision;
	const adult = body?.adult;
	if (
		!kind ||
		typeof noticeVersion !== "string" ||
		noticeVersion !== AI_NOTICE_VERSION[kind] ||
		typeof targetAccountId !== "string" ||
		targetAccountId.length === 0 ||
		typeof revision !== "number" ||
		!Number.isSafeInteger(revision) ||
		revision < 0 ||
		(adult !== undefined && typeof adult !== "boolean")
	)
		return refuse("bad_request");
	// Reject a notice opened under a different Account before touching adult_at or ai_permissions.
	if (targetAccountId !== accountId) return refuse("ai_permission_stale");
	if (adult !== true) {
		const row = await env.DB.prepare(
			"SELECT adult_at FROM auth_accounts WHERE id = ?1",
		)
			.bind(accountId)
			.first<{ adult_at: number | null }>();
		if (!row || row.adult_at === null) return refuse("adult_required");
	}
	const statements: D1PreparedStatement[] = [];
	if (adult === true) {
		statements.push(
			revision === 0
				? env.DB.prepare(
						`UPDATE auth_accounts SET adult_at = ?2
						 WHERE id = ?1 AND adult_at IS NULL
						   AND NOT EXISTS (SELECT 1 FROM ai_permissions WHERE account_id = ?1 AND kind = ?3)`,
					).bind(accountId, now, kind)
				: env.DB.prepare(
						`UPDATE auth_accounts SET adult_at = ?2
						 WHERE id = ?1 AND adult_at IS NULL
						   AND EXISTS (SELECT 1 FROM ai_permissions WHERE account_id = ?1 AND kind = ?3 AND revision = ?4)`,
					).bind(accountId, now, kind, revision),
		);
	}
	statements.push(
		revision === 0
			? env.DB.prepare(
					`INSERT OR IGNORE INTO ai_permissions (account_id, kind, state, notice_version, changed_at, revision)
					 VALUES (?1, ?2, 'granted', ?3, ?4, 1)`,
				).bind(accountId, kind, noticeVersion, now)
			: env.DB.prepare(
					`UPDATE ai_permissions
					 SET state = 'granted',
					     notice_version = ?3,
					     changed_at = ?4,
					     revision = revision + 1
					 WHERE account_id = ?1 AND kind = ?2 AND revision = ?5`,
				).bind(accountId, kind, noticeVersion, now, revision),
	);
	const results = await env.DB.batch(statements);
	if ((results.at(-1)?.meta.changes ?? 0) !== 1)
		return refuse("ai_permission_stale");
	return json(
		200,
		{
			ok: true,
			kind,
			state: "granted",
			noticeVersion,
			changedAt: now,
			revision: revision + 1,
			adult: true,
		},
		{ "set-cookie": signedIn.cookie },
	);
}

/** `GET /api/ai/usage`: the current period's AI actions, the limit, when it resets, and AI's state. */
async function usage(request: Request, env: AiEnv): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return refuse("signed_out");
	const rawKind = new URL(request.url).searchParams.get("kind");
	const kind =
		rawKind === null ? undefined : AI_KINDS.find((each) => each === rawKind);
	if (rawKind !== null && !kind) return refuse("bad_request");
	return json(200, await usageFor(env, signedIn.account.id, kind), {
		"set-cookie": signedIn.cookie,
	});
}

/** Clears every Account's AI usage rows older than 90 days. Run by the daily job. */
export async function pruneAiActions(env: Env, now: number): Promise<void> {
	await env.DB.prepare("DELETE FROM ai_actions WHERE created_at < ?1")
		.bind(now - KEEP_ROWS_MS)
		.run();
}

/** `/api/ai/<action>`: the AI service. */
export async function handleAi(
	request: Request,
	env: AiEnv,
	ctx: ExecutionContext,
	action: string | undefined,
): Promise<Response> {
	if (action === "usage")
		return request.method === "GET"
			? usage(request, env)
			: json(405, { error: "method_not_allowed" }, { allow: "GET" });
	if (action === "permission")
		return request.method === "POST"
			? setPermission(request, env)
			: json(405, { error: "method_not_allowed" }, { allow: "POST" });
	const kind = AI_KINDS.find((each) => each === action);
	if (kind) {
		if (request.method !== "POST")
			return json(405, { error: "method_not_allowed" }, { allow: "POST" });
		// Cloudflare may stop a request whose reader has gone: its action must still be settled.
		const answer = generate(kind, request, env, ctx).catch(() =>
			refuse("ai_failed"),
		);
		ctx.waitUntil(answer);
		return answer;
	}
	return notFound();
}
