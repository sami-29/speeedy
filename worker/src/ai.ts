import {
	AI_ERRORS,
	AI_HOSTS,
	AI_KINDS,
	AI_LANGUAGES,
	AI_MAX_TEXT_CHARS,
	type AiEffort,
	type AiErrorCode,
	type AiKind,
	type AiOutcome,
	type AiRequest,
	type AiState,
	type AiUsage,
	checkQuiz,
	checkReminder,
	type EntitlementAccount,
	hasFeature,
	isSessionLanguage,
	limit,
	OPENROUTER_EU_API,
	QUIZ_MAX_TOKENS,
	type QuizAnswer,
	quizRequest,
	REMINDER_MAX_TOKENS,
	type ReminderAnswer,
	reminderRequest,
	THINKING_TOKENS,
} from "@speeedy/contracts";
import { clock, requireSession } from "./auth";
import { entitlementOf } from "./billing/entitlement";
import { accountPeriodKey, periodResetsAt } from "./billing/monthly-period";
import { readCapped } from "./body";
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
/** Rows older than this are cleared by the daily job: no period lasts that long. */
const KEEP_ROWS_MS = 90 * 24 * 60 * 60 * 1000;
/** Room for the longest passage even if every character arrives escaped as `\uXXXX`. */
const MAX_BODY_BYTES = AI_MAX_TEXT_CHARS * 6 + 4096;
const MAX_ANSWER_BYTES = 256 * 1024;
/** The FLAGS_KV key that switches AI on: the owner writes `on` there, and anything else is off. */
const SWITCH_KEY = "ai";
const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1214";
const DEFAULT_BUDGET_USD = 20;
const DEFAULT_PROMPT_USD_PER_MILLION = 0.18;
const DEFAULT_COMPLETION_USD_PER_MILLION = 0.72;
/** A token count on the high side: English runs nearer four characters a token. */
const tokensOf = (chars: number) => Math.ceil(chars / 3);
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
function estimateOf(body: AiRequest, prices: Prices): number {
	const chars = body.messages.reduce(
		(sum, each) => sum + each.content.length,
		0,
	);
	return Math.ceil(
		(tokensOf(chars) + REQUEST_OVERHEAD_TOKENS) * prices.prompt +
			body.max_tokens * prices.completion,
	);
}

/** What the smallest request costs: with less than this left, AI is paused. */
function smallestEstimate(env: AiEnv): number {
	const quiz = settingsOf(env, "quiz");
	const reminder = settingsOf(env, "reminder");
	const thinking = reminder.effort === "low" ? THINKING_TOKENS : 0;
	return Math.ceil(
		Math.min(
			QUIZ_MAX_TOKENS * quiz.prices.completion,
			(REMINDER_MAX_TOKENS + thinking) * reminder.prices.completion,
		),
	);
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

export async function aiSwitchedOn(env: AiEnv): Promise<boolean> {
	if (!env.OPENROUTER_API_KEY) return false;
	try {
		const value = await env.FLAGS_KV.get(SWITCH_KEY);
		return value?.trim().toLowerCase() === "on";
	} catch {
		return false;
	}
}

async function stateOf(env: AiEnv, now: number): Promise<AiState> {
	if (!(await aiSwitchedOn(env))) return "off";
	const row = await env.DB.prepare(
		"SELECT used_microdollars FROM ai_global_budget WHERE month = ?1",
	)
		.bind(calendarMonth(now))
		.first<{ used_microdollars: number }>();
	const used = row?.used_microdollars ?? 0;
	return used + smallestEstimate(env) > budgetCap(env) ? "paused" : "on";
}

/** An action counts while it is used, or pending with its lease still running. */
const COUNTS = `(state = 'used' OR (state = 'pending' AND lease_until > ?3))`;

async function usageFor(
	env: AiEnv,
	accountId: string,
	account: EntitlementAccount,
	now: number,
): Promise<AiUsage> {
	const periodKey = await accountPeriodKey(env, accountId, now);
	const row = await env.DB.prepare(
		`SELECT COUNT(*) AS used FROM ai_actions
		 WHERE account_id = ?1 AND period_key = ?2 AND ${COUNTS}`,
	)
		.bind(accountId, periodKey, now)
		.first<{ used: number }>();
	return {
		used: row?.used ?? 0,
		limit: limit(account, "aiActionsPerMonth"),
		resetsAt: periodResetsAt(periodKey, now),
		state: await stateOf(env, now),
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

/** Sets aside `estimate` of this month's budget, in one statement, or says there is no room. */
async function reserveBudget(
	env: AiEnv,
	month: string,
	estimate: number,
	cap: number,
): Promise<boolean> {
	const [, reserved] = await env.DB.batch([
		env.DB.prepare(
			"INSERT OR IGNORE INTO ai_global_budget (month, used_microdollars) VALUES (?1, 0)",
		).bind(month),
		env.DB.prepare(
			`UPDATE ai_global_budget SET used_microdollars = used_microdollars + ?2
			 WHERE month = ?1 AND used_microdollars + ?2 <= ?3`,
		).bind(month, estimate, cap),
	]);
	return (reserved?.meta.changes ?? 0) === 1;
}

/** Replaces an estimate with what the call really cost. */
async function settleBudget(
	env: AiEnv,
	month: string,
	delta: number,
	cap: number,
	now: number,
): Promise<void> {
	if (delta !== 0)
		await env.DB.prepare(
			"UPDATE ai_global_budget SET used_microdollars = MAX(0, used_microdollars + ?2) WHERE month = ?1",
		)
			.bind(month, delta)
			.run();
	await notifyBudget(env, month, cap, now);
}

/**
 * An action that was or may yet be given back: refunded, or pending with its lease running.
 * An Account gets at most its monthly limit of these in a period, so failures it can cause
 * on purpose cannot drain the global budget.
 */
const GIVEN_BACK = `(state = 'refunded' OR (state = 'pending' AND lease_until > ?3))`;

/**
 * Takes one action, one of the Account's two slots, room in its burst limit and room in its
 * actions given back, in one statement: two requests at once cannot both take the last of
 * any of them.
 */
async function reserveAction(
	env: AiEnv,
	accountId: string,
	periodKey: string,
	kind: AiKind,
	monthly: number,
	now: number,
): Promise<{ id: string } | { refused: AiErrorCode; outcome: AiOutcome }> {
	const id = crypto.randomUUID();
	const inserted = await env.DB.prepare(
		`INSERT INTO ai_actions (id, account_id, kind, period_key, state, created_at, lease_until)
		 SELECT ?4, ?1, ?5, ?2, 'pending', ?3, ?6
		 WHERE (SELECT COUNT(*) FROM ai_actions
		        WHERE account_id = ?1 AND period_key = ?2 AND ${COUNTS}) < ?7
		   AND (SELECT COUNT(*) FROM ai_actions
		        WHERE account_id = ?1 AND period_key = ?2 AND ${GIVEN_BACK}) < ?7
		   AND (SELECT COUNT(*) FROM ai_actions
		        WHERE account_id = ?1 AND state = 'pending' AND lease_until > ?3) < ?8
		   AND (SELECT COUNT(*) FROM ai_actions
		        WHERE account_id = ?1 AND created_at > ?3 - ?9) < ?10`,
	)
		.bind(
			accountId,
			periodKey,
			now,
			id,
			kind,
			now + aiTiming.totalMs + LEASE_MARGIN_MS,
			monthly,
			MAX_IN_FLIGHT,
			BURST_WINDOW_MS,
			BURST_MAX,
		)
		.run();
	if ((inserted.meta.changes ?? 0) === 1) return { id };
	const counts = await env.DB.prepare(
		`SELECT
		   (SELECT COUNT(*) FROM ai_actions
		    WHERE account_id = ?1 AND period_key = ?2 AND ${COUNTS}) AS used,
		   (SELECT COUNT(*) FROM ai_actions
		    WHERE account_id = ?1 AND period_key = ?2 AND ${GIVEN_BACK}) AS given_back,
		   (SELECT COUNT(*) FROM ai_actions
		    WHERE account_id = ?1 AND state = 'pending' AND lease_until > ?3) AS running`,
	)
		.bind(accountId, periodKey, now)
		.first<{ used: number; given_back: number; running: number }>();
	if ((counts?.used ?? 0) >= monthly || (counts?.given_back ?? 0) >= monthly)
		return { refused: "ai_limit_reached", outcome: "quota_exceeded" };
	if ((counts?.running ?? 0) >= MAX_IN_FLIGHT)
		return { refused: "too_many_in_flight", outcome: "too_many_in_flight" };
	return { refused: "rate_limited", outcome: "rate_limited" };
}

/** An action that is settled once: used, or given back. */
function heldAction(env: AiEnv, id: string) {
	let settled = false;
	return {
		get settled() {
			return settled;
		},
		async use() {
			if (settled) return;
			settled = true;
			await env.DB.prepare(
				"UPDATE ai_actions SET state = 'used' WHERE id = ?1 AND state = 'pending'",
			)
				.bind(id)
				.run();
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
	body: AiRequest,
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
			body: JSON.stringify(body),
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
	account: EntitlementAccount,
	now: number,
	reader: AbortSignal,
	task: Task<Answer>,
): Promise<Response> {
	const capture = (outcome: AiOutcome) =>
		events.capture("ai_action", { kind: task.kind, outcome });
	const accountId = signedIn.account.id;
	const periodKey = await accountPeriodKey(env, accountId, now);
	const reserved = await reserveAction(
		env,
		accountId,
		periodKey,
		task.kind,
		limit(account, "aiActionsPerMonth"),
		now,
	);
	if ("refused" in reserved) {
		capture(reserved.outcome);
		return refuse(reserved.refused);
	}

	const action = heldAction(env, reserved.id);
	const month = calendarMonth(now);
	const cap = budgetCap(env);
	const { prices } = task;
	const estimate = estimateOf(task.request, prices);
	const started = Date.now();
	let sent = false;
	try {
		for (let attempt = 1; attempt <= 2; attempt++) {
			const left = aiTiming.totalMs - (Date.now() - started);
			if (attempt > 1 && left < aiTiming.minRetryMs) break;
			if (!(await reserveBudget(env, month, estimate, cap))) {
				await action.giveBack(sent);
				// One large request can miss while smaller ones still fit: only a real pause
				// sends the 100% email.
				await notifyBudget(
					env,
					month,
					cap,
					now,
					(await stateOf(env, now)) === "paused",
				);
				capture("budget_paused");
				return refuse("ai_budget_paused");
			}
			sent = true;
			const tried = await callModel(
				env,
				task.request,
				Math.min(aiTiming.tryMs, left),
				reader,
				prices,
				estimate,
			);
			await settleBudget(env, month, tried.cost - estimate, cap, now);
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
				const usage = await usageFor(env, accountId, account, now);
				await action.use();
				const response = json(
					200,
					{ ...answer, usage },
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
		if (!action.settled) await action.giveBack(sent).catch(() => {});
	}
}

const quizTask = (
	{ model, effort, prices }: ModelSettings,
	passage: string,
	language: string,
): Task<Omit<QuizAnswer, "usage">> => ({
	kind: "quiz",
	request: quizRequest({ model, passage, language, effort }),
	prices,
	check(content) {
		const checked = checkQuiz(content, passage);
		return checked.ok ? { questions: checked.questions } : null;
	},
});

/**
 * `POST /api/ai/quiz` or `POST /api/ai/reminder` with `{ passage, language }`. Guards in order: same-site, signed in,
 * Plus, AI switched on, size, then the reservations.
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
	const capture = (outcome: AiOutcome) =>
		events.capture("ai_action", { kind, outcome });
	const now = clock.now();
	const entitlement = await entitlementOf(env, signedIn.account.id, now);
	const account = entitlement ? { entitlement } : null;
	if (!hasFeature(account, "aiReading")) return refuse("plus_required");
	if (!(await aiSwitchedOn(env))) {
		capture("disabled");
		return refuse("ai_unavailable");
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
	const task: Task<Omit<QuizAnswer, "usage"> | Omit<ReminderAnswer, "usage">> =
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
	// Only the hosts the Privacy Policy names.
	task.request = {
		...task.request,
		provider: { ...task.request.provider, only: AI_HOSTS },
	};
	return runTask(env, events, signedIn, account, now, request.signal, task);
}

/** `GET /api/ai/usage`: this month's AI actions, the limit, when it resets, and AI's state. */
async function usage(request: Request, env: AiEnv): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return refuse("signed_out");
	const now = clock.now();
	const entitlement = await entitlementOf(env, signedIn.account.id, now);
	return json(
		200,
		await usageFor(
			env,
			signedIn.account.id,
			entitlement ? { entitlement } : null,
			now,
		),
		{ "set-cookie": signedIn.cookie },
	);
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
