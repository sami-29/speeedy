import { hasFeature, limit, MAX_VOICE_IN_FLIGHT } from "@speeedy/contracts";
import { clock, requireSession } from "./auth";
import { entitlementOf } from "./billing/entitlement";
import { monthlyPeriodKey } from "./billing/monthly-period";
import { readJson } from "./body";
import { sendMail } from "./mail";
import { json, notFound } from "./respond";
import { refuseCrossSite } from "./same-site";
import { createServerEvents } from "./server-events";

export type VoiceEnv = Env & {
	VOICE_SERVER_URL?: string;
	MODAL_KEY?: string;
	MODAL_SECRET?: string;
	/** Global monthly budget in audio hours (default 600 h). */
	VOICE_GLOBAL_BUDGET_HOURS?: string;
	/** Author email receiving 50%, 80%, and 100% global budget alerts. */
	OWNER_EMAIL?: string;
};

const MAX_BODY_BYTES = 4096;
const MAX_TEXT_CHARS = 500;
const RATE_WINDOW_MS = 5 * 60 * 1000;
/** ~4x real time over a 5-minute window (4 * 300 s = 1200 s). */
const RATE_WINDOW_MAX_SECONDS = 1200;
/** voice-server/app.py's `timeout` matches this, so Modal stops when the Worker stops waiting. */
const MODAL_TIMEOUT_MS = 20_000;
/** How long a place is held without a settle, so an evicted isolate never locks an Account out. */
const PLACE_LEASE_MS = MODAL_TIMEOUT_MS + 10_000;
/** Global cooldown on `/api/voice/warm` to prevent Modal DoW and global-budget drain. */
const WARM_COOLDOWN_MS = 60_000;
const DEFAULT_GLOBAL_BUDGET_HOURS = 600;
/** Nominal global-budget charge for a warm-up ping (seconds). */
const WARM_UP_SECONDS = 1;
const MIN_SPEED = 0.5;
const MAX_SPEED = 1.5;
const MAX_AUDIO_SECONDS = 300;
const SAFE_VOICE = /^[a-z0-9_]{1,40}$/;
/**
 * Timed-out requests keep their global charge but cost the Account nothing (ticket 121), so
 * they are limited on their own (security M1): once an Account's timeouts have kept this many
 * seconds in a day, counted from its first timeout, its requests are refused until the day is
 * over. 1,800 s is about 30 minutes of a voice server that answers nothing, two sentences of
 * about 10 s every 20 s; one Account can keep at most 31 days x (1,800 + 2 x 84) s, about 17 h,
 * of the global budget a month this way.
 */
const TIMEOUT_ALLOWANCE_SECONDS = 1800;
const TIMEOUT_WINDOW_MS = 24 * 60 * 60 * 1000;

function calendarMonth(now: number): string {
	return new Date(now).toISOString().slice(0, 7);
}

function globalCapSeconds(env: VoiceEnv): number {
	const parsed = Number(env.VOICE_GLOBAL_BUDGET_HOURS);
	const hours =
		Number.isFinite(parsed) && parsed > 0
			? parsed
			: DEFAULT_GLOBAL_BUDGET_HOURS;
	return hours * 3600;
}

/** Conservative audio length estimate (seconds) before Modal answers. */
export function estimateAudioSeconds(text: string, speed: number): number {
	return Math.max(1, Math.ceil(text.length / 12 / speed));
}

async function periodKeyFor(
	env: Env,
	accountId: string,
	now: number,
): Promise<string> {
	const row = await env.DB.prepare(
		"SELECT period_end FROM billing_entitlements WHERE account_id = ?1 AND status = 'active' AND period_end IS NOT NULL",
	)
		.bind(accountId)
		.first<{ period_end: number }>();
	return monthlyPeriodKey(row?.period_end ?? null, now);
}

async function notifyGlobalBudgetThresholds(
	env: VoiceEnv,
	month: string,
	capSeconds: number,
	now: number,
	paused = false,
): Promise<void> {
	const to = env.OWNER_EMAIL || env.MAIL_FROM;
	if (!to) return;
	const row = await env.DB.prepare(
		"SELECT used_seconds, notified_50_at, notified_80_at, notified_100_at FROM voice_global_budget WHERE month = ?1",
	)
		.bind(month)
		.first<{
			used_seconds: number;
			notified_50_at: number | null;
			notified_80_at: number | null;
			notified_100_at: number | null;
		}>();
	if (!row) return;
	const ratio = row.used_seconds / capSeconds;
	const checks: [
		boolean,
		"notified_50_at" | "notified_80_at" | "notified_100_at",
		string,
		boolean,
	][] = [
		[
			paused || ratio >= 1.0,
			"notified_100_at",
			"100% (Server Voices paused)",
			true,
		],
		[ratio >= 0.8, "notified_80_at", "80%", false],
		[ratio >= 0.5, "notified_50_at", "50%", false],
	];
	for (const [reached, col, label, isPause] of checks) {
		if (!reached || row[col] !== null) continue;
		// Claim atomically before sending so concurrent requests cannot send duplicate alerts.
		const claimed = await env.DB.prepare(
			`UPDATE voice_global_budget SET ${col} = ?2 WHERE month = ?1 AND ${col} IS NULL`,
		)
			.bind(month, now)
			.run();
		if ((claimed.meta.changes ?? 0) !== 1) continue;
		const sent = await sendMail(env, {
			to,
			subject: `Speeedy Server Voices global budget reached ${label} (${month})`,
			text: [
				`Server Voices monthly usage for ${month} reached ${Math.round(row.used_seconds / 3600)}h of ${Math.round(capSeconds / 3600)}h (${label}).`,
				isPause
					? "New Server Voice requests are paused until the next calendar month or until the budget is raised."
					: "No action needed unless usage keeps climbing.",
			].join("\n"),
		});
		if (!sent) {
			// Release claim so a later request can retry the email.
			await env.DB.prepare(
				`UPDATE voice_global_budget SET ${col} = NULL WHERE month = ?1 AND ${col} = ?2`,
			)
				.bind(month, now)
				.run();
		}
	}
}

/** Atomically reserves `seconds` against the global monthly budget. */
async function reserveGlobalBudget(
	env: VoiceEnv,
	month: string,
	seconds: number,
	capSeconds: number,
): Promise<boolean> {
	await env.DB.prepare(
		"INSERT OR IGNORE INTO voice_global_budget (month, used_seconds) VALUES (?1, 0)",
	)
		.bind(month)
		.run();
	const updated = await env.DB.prepare(
		`UPDATE voice_global_budget
		 SET used_seconds = used_seconds + ?2
		 WHERE month = ?1 AND used_seconds + ?2 <= ?3`,
	)
		.bind(month, seconds, capSeconds)
		.run();
	return (updated.meta.changes ?? 0) === 1;
}

async function adjustGlobalBudget(
	env: VoiceEnv,
	month: string,
	deltaSeconds: number,
	capSeconds: number,
	now: number,
): Promise<void> {
	if (deltaSeconds !== 0) {
		await env.DB.prepare(
			"UPDATE voice_global_budget SET used_seconds = MAX(0, used_seconds + ?2) WHERE month = ?1",
		)
			.bind(month, deltaSeconds)
			.run();
	}
	await notifyGlobalBudgetThresholds(env, month, capSeconds, now);
}

/** One request's hold on a place and on its Account's estimate. */
interface Reservation {
	placeId: string;
	accountId: string;
	periodKey: string;
	estimate: number;
}

/**
 * Frees the request's own place and moves the Account's charge by `delta`. Deleting by the
 * place's id means a settle that lands after the lease expired touches no other request's place.
 */
function endReservation(
	env: Env,
	reservation: Reservation,
	delta: number,
): D1PreparedStatement[] {
	return [
		env.DB.prepare("DELETE FROM voice_places WHERE id = ?1").bind(
			reservation.placeId,
		),
		env.DB.prepare(
			`UPDATE voice_usage
			 SET used_seconds = MAX(0, used_seconds + ?3),
			     window_seconds = MAX(0, window_seconds + ?3)
			 WHERE account_id = ?1 AND period_key = ?2`,
		).bind(reservation.accountId, reservation.periodKey, delta),
	];
}

/** Gives the Account back its estimate. */
async function releaseReservation(env: Env, reservation: Reservation) {
	await env.DB.batch(endReservation(env, reservation, -reservation.estimate));
}

/**
 * Gives the Account back its estimate, and counts it against the Account's timeouts: the
 * global budget keeps it. A day after the first, the count starts again.
 */
async function releaseTimedOut(
	env: Env,
	reservation: Reservation,
	now: number,
) {
	await env.DB.batch([
		...endReservation(env, reservation, -reservation.estimate),
		env.DB.prepare(
			`INSERT INTO voice_timeouts (account_id, window_start, seconds) VALUES (?1, ?2, ?3)
			 ON CONFLICT (account_id) DO UPDATE SET
			   window_start = CASE WHEN window_start + ?4 <= ?2 THEN ?2 ELSE window_start END,
			   seconds = CASE WHEN window_start + ?4 <= ?2 THEN ?3 ELSE seconds + ?3 END`,
		).bind(reservation.accountId, now, reservation.estimate, TIMEOUT_WINDOW_MS),
	]);
}

/** Charges the Account the real length instead of the estimate. */
async function settleReservation(
	env: Env,
	reservation: Reservation,
	actual: number,
) {
	await env.DB.batch(
		endReservation(env, reservation, actual - reservation.estimate),
	);
}

/**
 * Takes one of the Account's places and reserves `estimate` against its quota and its 5-minute
 * window, all in one D1 transaction. Undefined if any limit says no, its timeouts' too.
 */
async function reserve(
	env: Env,
	accountId: string,
	periodKey: string,
	estimate: number,
	capSeconds: number,
	now: number,
): Promise<Reservation | undefined> {
	const placeId = crypto.randomUUID();
	const results = await env.DB.batch([
		env.DB.prepare(
			"DELETE FROM voice_places WHERE account_id = ?1 AND expires_at <= ?2",
		).bind(accountId, now),
		env.DB.prepare(
			`INSERT OR IGNORE INTO voice_usage (account_id, period_key, window_start)
			 VALUES (?1, ?2, ?3)`,
		).bind(accountId, periodKey, now),
		env.DB.prepare(
			`INSERT INTO voice_places (id, account_id, expires_at)
			 SELECT ?3, ?1, ?4
			 WHERE (SELECT COUNT(*) FROM voice_places WHERE account_id = ?1 AND expires_at > ?5) < ?6
			   AND EXISTS (
			     SELECT 1 FROM voice_usage
			     WHERE account_id = ?1 AND period_key = ?2
			       AND used_seconds + ?7 <= ?8
			       AND (CASE WHEN window_start + ?9 <= ?5 THEN 0 ELSE window_seconds END) + ?7 <= ?10
			   )
			   AND NOT EXISTS (
			     SELECT 1 FROM voice_timeouts
			     WHERE account_id = ?1 AND window_start + ?11 > ?5 AND seconds >= ?12
			   )`,
		).bind(
			accountId,
			periodKey,
			placeId,
			now + PLACE_LEASE_MS,
			now,
			MAX_VOICE_IN_FLIGHT,
			estimate,
			capSeconds,
			RATE_WINDOW_MS,
			RATE_WINDOW_MAX_SECONDS,
			TIMEOUT_WINDOW_MS,
			TIMEOUT_ALLOWANCE_SECONDS,
		),
		env.DB.prepare(
			`UPDATE voice_usage
			 SET used_seconds = used_seconds + ?4,
			     window_start = CASE WHEN window_start + ?5 <= ?6 THEN ?6 ELSE window_start END,
			     window_seconds = (CASE WHEN window_start + ?5 <= ?6 THEN 0 ELSE window_seconds END) + ?4
			 WHERE account_id = ?1 AND period_key = ?2
			   AND EXISTS (SELECT 1 FROM voice_places WHERE id = ?3)`,
		).bind(accountId, periodKey, placeId, estimate, RATE_WINDOW_MS, now),
	]);
	if ((results[2]?.meta.changes ?? 0) !== 1) return undefined;
	return { placeId, accountId, periodKey, estimate };
}

/** Daily cron: places whose request never settled (an evicted isolate), and timeouts' days that are over. */
export async function clearExpiredVoicePlaces(
	env: Env,
	now: number,
): Promise<void> {
	await env.DB.batch([
		env.DB.prepare("DELETE FROM voice_places WHERE expires_at <= ?1").bind(now),
		env.DB.prepare(
			"DELETE FROM voice_timeouts WHERE window_start + ?2 <= ?1",
		).bind(now, TIMEOUT_WINDOW_MS),
	]);
}

/** A Modal call that threw: a timeout, after which Modal may still be working on it, or a failure. */
function failedCall(error: unknown) {
	const timedOut =
		error instanceof DOMException && error.name === "TimeoutError";
	return {
		timedOut,
		outcome: timedOut ? "timeout" : "upstream_error",
		response: () =>
			json(timedOut ? 504 : 502, {
				error: timedOut ? "voice_timeout" : "voice_failed",
			}),
	} as const;
}

async function speak(
	request: Request,
	env: VoiceEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const refused = refuseCrossSite(request);
	if (refused) return refused;
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	// Before any more D1 work: a refused call would otherwise cost about six queries. Not
	// recorded: a script past the limit would send as many events as it sends calls.
	const limited = await env.VOICE_LIMITER.limit({
		key: `voice-speak:${signedIn.account.id}`,
	});
	if (!limited.success)
		return json(429, { error: "too_many_requests" }, { "retry-after": "60" });

	const events = createServerEvents(env, ctx);
	const entitlement = await entitlementOf(
		env,
		signedIn.account.id,
		clock.now(),
	);
	const account = entitlement ? { entitlement } : null;
	if (!hasFeature(account, "serverVoices")) {
		return json(403, { error: "plus_required" });
	}
	if (!env.VOICE_SERVER_URL || !env.MODAL_KEY || !env.MODAL_SECRET) {
		return json(503, { error: "voice_unavailable" });
	}

	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { text?: unknown; voice?: unknown; speed?: unknown; account?: unknown }
		| undefined;
	// Read once the body is in: a body held open must not date the lease back.
	const now = clock.now();
	// The Account the app asked under (security L3). Left out by an app opened before it was sent.
	if (body?.account !== undefined && body.account !== signedIn.account.id) {
		events.capture("voice_request", { outcome: "account_changed" });
		return json(409, { error: "account_changed" });
	}
	const text = typeof body?.text === "string" ? body.text.trim() : "";
	const voice = typeof body?.voice === "string" ? body.voice : "";
	const speed = body?.speed === undefined ? 1 : body.speed;
	if (
		!text ||
		text.length > MAX_TEXT_CHARS ||
		!SAFE_VOICE.test(voice) ||
		typeof speed !== "number" ||
		!Number.isFinite(speed) ||
		speed < MIN_SPEED ||
		speed > MAX_SPEED
	) {
		events.capture("voice_request", { outcome: "bad_request" });
		return json(400, { error: "bad_request" });
	}

	const estimate = estimateAudioSeconds(text, speed);
	const capSeconds = limit(account, "voiceHoursPerMonth") * 3600;
	const month = calendarMonth(now);
	const globalCap = globalCapSeconds(env);
	const periodKey = await periodKeyFor(env, signedIn.account.id, now);

	// 1. Take a place and reserve against the Account's quota and its 5-minute window.
	const reservation = await reserve(
		env,
		signedIn.account.id,
		periodKey,
		estimate,
		capSeconds,
		now,
	);
	if (!reservation) {
		const cur = await env.DB.prepare(
			`SELECT used_seconds,
			   (SELECT COUNT(*) FROM voice_places WHERE account_id = ?1 AND expires_at > ?3) AS places,
			   (SELECT window_start FROM voice_timeouts
			    WHERE account_id = ?1 AND window_start + ?4 > ?3 AND seconds >= ?5) AS timeouts_since
			 FROM voice_usage WHERE account_id = ?1 AND period_key = ?2`,
		)
			.bind(
				signedIn.account.id,
				periodKey,
				now,
				TIMEOUT_WINDOW_MS,
				TIMEOUT_ALLOWANCE_SECONDS,
			)
			.first<{
				used_seconds: number;
				places: number;
				timeouts_since: number | null;
			}>();
		if (cur && cur.used_seconds + estimate > capSeconds) {
			events.capture("voice_request", { outcome: "quota_exceeded" });
			return json(429, { error: "voice_hours_exhausted" });
		}
		if (cur?.timeouts_since != null) {
			events.capture("voice_request", { outcome: "too_many_timeouts" });
			const wait = cur.timeouts_since + TIMEOUT_WINDOW_MS - now;
			return json(
				429,
				{ error: "too_many_timeouts" },
				{ "retry-after": String(Math.ceil(wait / 1000)) },
			);
		}
		const reason =
			(cur?.places ?? 0) >= MAX_VOICE_IN_FLIGHT
				? "too_many_in_flight"
				: "rate_limited";
		events.capture("voice_request", { outcome: reason });
		return json(429, { error: reason });
	}

	// 2. Atomically reserve against the global monthly budget before calling Modal.
	if (!(await reserveGlobalBudget(env, month, estimate, globalCap))) {
		await releaseReservation(env, reservation);
		await notifyGlobalBudgetThresholds(env, month, globalCap, now, true);
		events.capture("voice_request", { outcome: "budget_paused" });
		return json(503, { error: "voice_budget_paused" });
	}

	let upstream: Response;
	try {
		upstream = await fetch(env.VOICE_SERVER_URL, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"modal-key": env.MODAL_KEY,
				"modal-secret": env.MODAL_SECRET,
			},
			body: JSON.stringify({ text, voice, speed }),
			signal: AbortSignal.timeout(MODAL_TIMEOUT_MS),
		});
	} catch (error) {
		const failed = failedCall(error);
		// After a timeout Modal may still be working on it, so the global budget keeps the
		// estimate. The reader got nothing, so the Account is not charged, but its timeouts
		// count it.
		if (failed.timedOut) await releaseTimedOut(env, reservation, clock.now());
		else await releaseReservation(env, reservation);
		await adjustGlobalBudget(
			env,
			month,
			failed.timedOut ? 0 : -estimate,
			globalCap,
			now,
		);
		events.capture("voice_request", { outcome: failed.outcome });
		return failed.response();
	}

	if (!upstream.ok) {
		await releaseReservation(env, reservation);
		await adjustGlobalBudget(env, month, -estimate, globalCap, now);
		if (upstream.status === 400) {
			events.capture("voice_request", { outcome: "bad_request" });
			return json(400, { error: "bad_request" });
		}
		events.capture("voice_request", { outcome: "upstream_error" });
		return json(502, { error: "voice_failed" });
	}

	// A missing or unreadable length is charged at the estimate; a length over the most a
	// sentence can take is charged as that most.
	const rawSeconds = Number(upstream.headers.get("x-audio-seconds"));
	const actual =
		Number.isFinite(rawSeconds) && rawSeconds > 0
			? Math.min(rawSeconds, MAX_AUDIO_SECONDS)
			: estimate;

	await settleReservation(env, reservation, actual);
	await adjustGlobalBudget(env, month, actual - estimate, globalCap, now);
	events.capture("voice_request", { outcome: "ok" });

	const rawContentType = upstream.headers.get("content-type") ?? "";
	const contentType = rawContentType.startsWith("audio/")
		? rawContentType
		: "audio/mp4";
	const headers = new Headers({
		"content-type": contentType,
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
		"x-audio-seconds": String(actual),
		// No cookie: an answer that lands after a sign-out would put the old Account's back
		// over the next one's (security L4). The plan and usage routes renew it.
	});
	const timings = upstream.headers.get("x-word-timings");
	if (timings) headers.set("x-word-timings", timings);

	return new Response(upstream.body, { status: 200, headers });
}

/**
 * Warm-up route: pings Modal and counts toward the global budget only, never the Account's.
 * Per-Account rate-limited and guarded by a 60 s global cooldown so repeated calls short-circuit.
 */
async function warm(
	request: Request,
	env: VoiceEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const refused = refuseCrossSite(request);
	if (refused) return refused;
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });

	const now = clock.now();
	const entitlement = await entitlementOf(env, signedIn.account.id, now);
	if (!hasFeature(entitlement ? { entitlement } : null, "serverVoices")) {
		return json(403, { error: "plus_required" });
	}
	if (!env.VOICE_SERVER_URL || !env.MODAL_KEY || !env.MODAL_SECRET) {
		return json(503, { error: "voice_unavailable" });
	}

	const limited = await env.BILLING_LIMITER.limit({
		key: `voice-warm:${signedIn.account.id}`,
	});
	if (!limited.success) return json(429, { error: "rate_limited" });

	const events = createServerEvents(env, ctx);
	const month = calendarMonth(now);
	const globalCap = globalCapSeconds(env);

	// Ensure row exists and check 60 s global warm-up cooldown atomically.
	await env.DB.prepare(
		"INSERT OR IGNORE INTO voice_global_budget (month, used_seconds) VALUES (?1, 0)",
	)
		.bind(month)
		.run();
	const cooldown = await env.DB.prepare(
		`UPDATE voice_global_budget
		 SET last_warmed_at = ?2
		 WHERE month = ?1
		   AND (last_warmed_at IS NULL OR last_warmed_at + ?3 <= ?2)
		   AND used_seconds + ?4 <= ?5`,
	)
		.bind(month, now, WARM_COOLDOWN_MS, WARM_UP_SECONDS, globalCap)
		.run();

	if ((cooldown.meta.changes ?? 0) === 0) {
		const row = await env.DB.prepare(
			"SELECT used_seconds FROM voice_global_budget WHERE month = ?1",
		)
			.bind(month)
			.first<{ used_seconds: number }>();
		if ((row?.used_seconds ?? 0) + WARM_UP_SECONDS > globalCap) {
			await notifyGlobalBudgetThresholds(env, month, globalCap, now, true);
			events.capture("voice_request", { outcome: "budget_paused" });
			return json(503, { error: "voice_budget_paused" });
		}
		// Already warmed within the last 60 s: return 204 without calling Modal or charging budget.
		return new Response(null, {
			status: 204,
			headers: { "cache-control": "no-store", "set-cookie": signedIn.cookie },
		});
	}

	if (!(await reserveGlobalBudget(env, month, WARM_UP_SECONDS, globalCap))) {
		await notifyGlobalBudgetThresholds(env, month, globalCap, now, true);
		events.capture("voice_request", { outcome: "budget_paused" });
		return json(503, { error: "voice_budget_paused" });
	}

	try {
		const res = await fetch(env.VOICE_SERVER_URL, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"modal-key": env.MODAL_KEY,
				"modal-secret": env.MODAL_SECRET,
			},
			body: JSON.stringify({ warm: true }),
			signal: AbortSignal.timeout(MODAL_TIMEOUT_MS),
		});
		if (!res.ok) {
			await adjustGlobalBudget(env, month, -WARM_UP_SECONDS, globalCap, now);
			events.capture("voice_request", { outcome: "upstream_error" });
			return json(502, { error: "voice_failed" });
		}
	} catch (error) {
		const failed = failedCall(error);
		// As in `speak`: a warm-up that timed out may still be starting a container.
		await adjustGlobalBudget(
			env,
			month,
			failed.timedOut ? 0 : -WARM_UP_SECONDS,
			globalCap,
			now,
		);
		events.capture("voice_request", { outcome: failed.outcome });
		return failed.response();
	}

	await notifyGlobalBudgetThresholds(env, month, globalCap, now);
	events.capture("voice_request", { outcome: "warm" });
	return new Response(null, {
		status: 204,
		headers: { "cache-control": "no-store", "set-cookie": signedIn.cookie },
	});
}

/** `GET /api/voice/usage`: Account's Voice Hours used and cap for the current month. */
async function usage(request: Request, env: VoiceEnv): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const now = clock.now();
	const entitlement = await entitlementOf(env, signedIn.account.id, now);
	const account = entitlement ? { entitlement } : null;
	const limitSeconds = limit(account, "voiceHoursPerMonth") * 3600;
	const periodKey = await periodKeyFor(env, signedIn.account.id, now);
	const row = await env.DB.prepare(
		"SELECT used_seconds FROM voice_usage WHERE account_id = ?1 AND period_key = ?2",
	)
		.bind(signedIn.account.id, periodKey)
		.first<{ used_seconds: number }>();
	return json(
		200,
		{
			usedSeconds: row?.used_seconds ?? 0,
			limitSeconds,
			periodKey,
			// Listen sends it with each sentence, and keeps the Server Voice consent with it.
			account: signedIn.account.id,
		},
		{ "set-cookie": signedIn.cookie },
	);
}

/** `/api/voice/<action>`: metered Server Voice routes (ticket 58). */
export async function handleVoice(
	request: Request,
	env: VoiceEnv,
	ctx: ExecutionContext,
	action: string | undefined,
): Promise<Response> {
	if (action === "usage") {
		return request.method === "GET"
			? usage(request, env)
			: json(405, { error: "method_not_allowed" }, { allow: "GET" });
	}
	if (action === "speak") {
		if (request.method !== "POST")
			return json(405, { error: "method_not_allowed" }, { allow: "POST" });
		// Cloudflare may stop a request whose reader has gone. Its place and reservation
		// must still be settled.
		const answer = speak(request, env, ctx);
		ctx.waitUntil(answer.catch(() => {}));
		return answer;
	}
	if (action === "warm") {
		return request.method === "POST"
			? warm(request, env, ctx)
			: json(405, { error: "method_not_allowed" }, { allow: "POST" });
	}
	return notFound();
}
