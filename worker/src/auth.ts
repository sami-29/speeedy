import { env as workerEnv } from "cloudflare:workers";
import { SURFACES, type Surface, TURNSTILE_ACTION } from "@speeedy/contracts";
import { readJson } from "./body";
import { emailAddress } from "./email";
import { sendMail } from "./mail";
import { json, notFound } from "./respond";
import { refuseCrossSite } from "./same-site";

const MAX_BODY_BYTES = 4096;
const CODE_TTL_MS = 10 * 60 * 1000;
/** Codes per address: 3 in any 15-minute window, 10 a day. */
const WINDOW_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CODES_PER_DAY = 10;
/** Wrong tries that kill a code. */
const TRIES_PER_CODE = 5;
const CODE = /^\d{6}$/;
/** The one cookie Speeedy itself sets: a Sign-in, for a year from its last use. */
const SESSION_COOKIE = "__Host-speeedy_session";
const SESSION_MAX_AGE_S = 365 * 24 * 60 * 60;
/** How long an Account that never paid is kept. */
const UNPAID_ACCOUNT_MS = 7 * DAY_MS;

/**
 * Where auth reads the time. Tests set it to move through code lifetimes and limit windows
 * without faking Date for the whole runtime, which other test files share.
 */
export const clock = { now: (): number => Date.now() };

const encoder = new TextEncoder();

const hex = (bytes: ArrayBuffer) =>
	[...new Uint8Array(bytes)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

/** HMAC-SHA-256 under AUTH_SECRET, as hex. Keys email addresses and codes. */
async function keyed(env: Env, value: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(env.AUTH_SECRET),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

/** A uniformly random 6-digit code. */
function newCode(): string {
	const limit = 4_294_000_000; // the largest multiple of 1,000,000 under 2^32
	const word = new Uint32Array(1);
	do crypto.getRandomValues(word);
	while ((word[0] ?? limit) >= limit);
	return String((word[0] ?? 0) % 1_000_000).padStart(6, "0");
}

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/**
 * Whether Turnstile accepts the widget's token, made on this host by the sign-in widget. The
 * reader's IP is not sent. Any failure, including Cloudflare not answering, counts as not
 * passed.
 */
async function turnstilePasses(
	env: Env,
	token: unknown,
	hostname: string,
): Promise<boolean> {
	if (typeof token !== "string" || token === "" || token.length > 2048)
		return false;
	try {
		const response = await fetch(SITEVERIFY, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				secret: env.TURNSTILE_SECRET_KEY,
				response: token,
			}),
		});
		const result = (await response.json()) as {
			success?: unknown;
			hostname?: unknown;
			action?: unknown;
		};
		return (
			result.success === true &&
			result.hostname === hostname &&
			result.action === TURNSTILE_ACTION
		);
	} catch {
		return false;
	}
}

/**
 * Keeps what the privacy policy promises: a code's hash lives 10 minutes, a limit row a day,
 * a Sign-in a year from its last use, and an Account that never paid 7 days. Its Sign-ins go
 * with it (ON DELETE CASCADE). The Worker's cron runs this every minute.
 */
export async function sweepAuth(env: Env, now: number): Promise<void> {
	await env.DB.batch([
		// Only Accounts that never paid, and none billing still holds: billing marks a paid one
		// in its entitlement row, and keeps a customer row until the provider's record is gone
		// (billing.sweepBilling runs first). What happens 30 days after Plus ends is the Plus
		// lifecycle's (ticket 51).
		env.DB.prepare(
			`DELETE FROM auth_accounts WHERE created_at <= ?1
			 AND NOT EXISTS (SELECT 1 FROM billing_entitlements b
			   WHERE b.account_id = auth_accounts.id AND b.first_active_at IS NOT NULL)
			 AND NOT EXISTS (SELECT 1 FROM billing_customers c
			   WHERE c.account_id = auth_accounts.id)`,
		).bind(now - UNPAID_ACCOUNT_MS),
		env.DB.prepare(
			"UPDATE auth_codes SET code_hash = NULL, expires_at = NULL WHERE expires_at <= ?1",
		).bind(now),
		// A row goes once its day has passed, its code is gone and its newest send is out of
		// the 15-minute window, so no limit forgets a code it should still count.
		env.DB.prepare(
			"DELETE FROM auth_codes WHERE day_start <= ?1 AND code_hash IS NULL AND sent_1 <= ?2",
		).bind(now - DAY_MS, now - WINDOW_MS),
		env.DB.prepare("DELETE FROM auth_sessions WHERE last_used_at <= ?1").bind(
			now - SESSION_MAX_AGE_S * 1000,
		),
	]);
}

/** The limiters' key. The IP is used for nothing else: it is not stored, logged or sent on. */
const ipOf = (request: Request) =>
	request.headers.get("cf-connecting-ip") ?? "unknown";

async function sendCode(request: Request, env: Env): Promise<Response> {
	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { email?: unknown; turnstile?: unknown }
		| undefined;
	if (!(await env.AUTH_LIMITER.limit({ key: ipOf(request) })).success)
		return json(429, { error: "rate_limited" });
	const host = new URL(request.url).hostname;
	if (!(await turnstilePasses(env, body?.turnstile, host)))
		return json(403, { error: "challenge_failed" });
	// Lowercased, so one person's address is one Account however they type it.
	const email = emailAddress(body?.email)?.toLowerCase();
	if (!email) return json(400, { error: "invalid_request" });
	const code = newCode();
	const now = clock.now();
	// One statement stores the code and counts it, so two requests at once cannot both pass
	// a limit. The row keeps the times of the last three codes: a fourth may go out once the
	// oldest of them is 15 minutes old. Over either limit the row is left as it was and
	// nothing comes back.
	const stored = await env.DB.prepare(
		`INSERT INTO auth_codes (email_key, code_hash, expires_at, tries, sent_1, day_start, day_count)
		 VALUES (?1, ?2, ?3, 0, ?4, ?4, 1)
		 ON CONFLICT (email_key) DO UPDATE SET
		   code_hash = excluded.code_hash,
		   expires_at = excluded.expires_at,
		   tries = 0,
		   sent_3 = auth_codes.sent_2,
		   sent_2 = auth_codes.sent_1,
		   sent_1 = ?4,
		   day_start = CASE WHEN auth_codes.day_start <= ?4 - ?6 THEN ?4 ELSE auth_codes.day_start END,
		   day_count = CASE WHEN auth_codes.day_start <= ?4 - ?6 THEN 1 ELSE auth_codes.day_count + 1 END
		 WHERE (auth_codes.sent_3 IS NULL OR auth_codes.sent_3 <= ?4 - ?5)
		   AND (auth_codes.day_start <= ?4 - ?6 OR auth_codes.day_count < ?7)
		 RETURNING email_key`,
	)
		.bind(
			await keyed(env, email),
			await keyed(env, code),
			now + CODE_TTL_MS,
			now,
			WINDOW_MS,
			DAY_MS,
			CODES_PER_DAY,
		)
		.first();
	if (!stored) return json(429, { error: "rate_limited" });
	const mailed = await sendMail(env, {
		to: email,
		subject: `${code} is your Speeedy code`,
		text: `${code}\n\nEnter this code in Speeedy to sign in. It works once, for 10 minutes.\n\nIf you did not ask for it, ignore this email.`,
	});
	if (!mailed) return json(502, { error: "mail_failed" });
	return json(200, { ok: true });
}

const base64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");

/** The session row's id: the SHA-256 of the cookie's token, as hex. */
async function sessionId(token: string): Promise<string> {
	return hex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
}

const sessionCookie = (token: string) =>
	`${SESSION_COOKIE}=${token}; Max-Age=${SESSION_MAX_AGE_S}; Path=/; Secure; HttpOnly; SameSite=Lax`;

async function verify(request: Request, env: Env): Promise<Response> {
	if (!(await env.VERIFY_LIMITER.limit({ key: ipOf(request) })).success)
		return json(429, { error: "rate_limited" });
	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { email?: unknown; code?: unknown; surface?: unknown }
		| undefined;
	const email = emailAddress(body?.email)?.toLowerCase();
	const code = body?.code;
	const surface = body?.surface;
	if (
		!email ||
		typeof code !== "string" ||
		!CODE.test(code) ||
		!SURFACES.includes(surface as Surface)
	)
		return json(400, { error: "invalid_request" });
	const now = clock.now();
	const emailKey = await keyed(env, email);
	// Each guess claims one of the code's tries in the same statement that compares it, so
	// guesses arriving together still get 5 between them. A right guess uses the code up; the
	// fifth try kills it either way. SET reads the row as it was before this statement.
	const tried = await env.DB.prepare(
		`UPDATE auth_codes SET
		   tries = tries + 1,
		   last_try_matched = (code_hash = ?2),
		   code_hash = CASE WHEN code_hash = ?2 OR tries + 1 >= ?4 THEN NULL ELSE code_hash END,
		   expires_at = CASE WHEN code_hash = ?2 OR tries + 1 >= ?4 THEN NULL ELSE expires_at END
		 WHERE email_key = ?1 AND code_hash IS NOT NULL AND expires_at > ?3 AND tries < ?4
		 RETURNING last_try_matched`,
	)
		.bind(emailKey, await keyed(env, code), now, TRIES_PER_CODE)
		.first<{ last_try_matched: number }>();
	if (tried?.last_try_matched !== 1) return json(400, { error: "wrong_code" });
	const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
	// One batch is one transaction: the sweep cannot delete the Account between the two.
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO auth_accounts (id, email, created_at) VALUES (?1, ?2, ?3)
			 ON CONFLICT (email) DO NOTHING`,
		).bind(crypto.randomUUID(), email, now),
		env.DB.prepare(
			`INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface)
			 SELECT ?1, id, ?3, ?3, ?4 FROM auth_accounts WHERE email = ?2`,
		).bind(await sessionId(token), email, now, surface),
	]);
	return json(200, { ok: true }, { "set-cookie": sessionCookie(token) });
}

/** The session token in a request's cookies, if it carries one. */
function tokenFrom(request: Request): string | undefined {
	for (const part of (request.headers.get("cookie") ?? "").split(";")) {
		const [name, ...value] = part.trim().split("=");
		if (name === SESSION_COOKIE) return value.join("=") || undefined;
	}
	return undefined;
}

export interface SignedIn {
	account: { id: string; email: string };
	/** A Set-Cookie header that restarts the cookie's year; send it with the response. */
	cookie: string;
}

/**
 * The signed-in Account behind a request, or null. Other modules call this before anything
 * that needs an Account.
 */
export async function requireSession(
	request: Request,
): Promise<SignedIn | null> {
	const token = tokenFrom(request);
	if (!token) return null;
	const id = await sessionId(token);
	const now = clock.now();
	const row = await workerEnv.DB.prepare(
		`SELECT a.id, a.email, s.last_used_at FROM auth_sessions s
		 JOIN auth_accounts a ON a.id = s.account_id
		 WHERE s.id = ?1`,
	)
		.bind(id)
		.first<{ id: string; email: string; last_used_at: number }>();
	if (!row) return null;
	if (now - row.last_used_at >= SESSION_MAX_AGE_S * 1000) {
		await workerEnv.DB.prepare("DELETE FROM auth_sessions WHERE id = ?1")
			.bind(id)
			.run();
		return null;
	}
	// The year restarts on use. Writing once a day at most keeps reads cheap.
	if (now - row.last_used_at >= DAY_MS)
		await workerEnv.DB.prepare(
			"UPDATE auth_sessions SET last_used_at = ?2 WHERE id = ?1",
		)
			.bind(id, now)
			.run();
	return {
		account: { id: row.id, email: row.email },
		cookie: sessionCookie(token),
	};
}

/** Records the Account's 18+ tick, keeping the date of the first one. */
export async function confirmAdult(
	env: Env,
	accountId: string,
	now: number,
): Promise<void> {
	await env.DB.prepare(
		"UPDATE auth_accounts SET adult_at = ?2 WHERE id = ?1 AND adult_at IS NULL",
	)
		.bind(accountId, now)
		.run();
}

/** `/api/auth/<action>`: the auth module's routes. */
export async function handleAuth(
	request: Request,
	env: Env,
	_ctx: ExecutionContext,
	action: string | undefined,
): Promise<Response> {
	if (request.method !== "POST")
		return json(405, { error: "method_not_allowed" }, { allow: "POST" });
	const refused = refuseCrossSite(request);
	if (refused) return refused;
	if (action === "code") return sendCode(request, env);
	if (action === "verify") return verify(request, env);
	return notFound();
}
