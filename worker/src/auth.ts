import { env as workerEnv } from "cloudflare:workers";
import { SURFACES, type Surface } from "@speeedy/contracts";
import { readCapped } from "./body";
import { emailAddress } from "./email";
import { sendMail } from "./mail";
import { json, notFound } from "./respond";

const MAX_BODY_BYTES = 4096;
const CODE_TTL_MS = 10 * 60 * 1000;
/** Codes per address: 3 in any 15-minute window, 10 a day. */
const WINDOW_MS = 15 * 60 * 1000;
const CODES_PER_WINDOW = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const CODES_PER_DAY = 10;
/** Wrong tries that kill a code. */
const TRIES_PER_CODE = 5;
const CODE = /^\d{6}$/;
/** The one cookie Speeedy sets, for a year from the session's last use. */
const SESSION_COOKIE = "__Host-speeedy_session";
const SESSION_MAX_AGE_S = 365 * 24 * 60 * 60;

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

async function readJson(request: Request): Promise<unknown> {
	const text = await readCapped(request, MAX_BODY_BYTES);
	if (text === null) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/**
 * Whether Turnstile accepts the widget's token. The reader's IP is not sent. Any failure,
 * including Cloudflare not answering, counts as not passed.
 */
async function turnstilePasses(env: Env, token: unknown): Promise<boolean> {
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
		const result = (await response.json()) as { success?: unknown };
		return result.success === true;
	} catch {
		return false;
	}
}

/**
 * Keeps what the privacy policy promises: a code's hash lives 10 minutes, a limit row a day,
 * a session a year from its last use. Runs on every send-code and verify.
 */
async function sweep(env: Env, now: number): Promise<void> {
	await env.DB.batch([
		env.DB.prepare(
			"UPDATE auth_codes SET code_hash = NULL, expires_at = NULL WHERE expires_at <= ?1",
		).bind(now),
		env.DB.prepare(
			"DELETE FROM auth_codes WHERE day_start <= ?1 AND code_hash IS NULL",
		).bind(now - DAY_MS),
		env.DB.prepare("DELETE FROM auth_sessions WHERE last_used_at <= ?1").bind(
			now - SESSION_MAX_AGE_S * 1000,
		),
	]);
}

async function sendCode(request: Request, env: Env): Promise<Response> {
	const body = (await readJson(request)) as
		| { email?: unknown; turnstile?: unknown }
		| undefined;
	// The IP is the limiter's key and nothing else: it is not stored, logged or sent on.
	const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
	if (!(await env.AUTH_LIMITER.limit({ key: ip })).success)
		return json(429, { error: "rate_limited" });
	if (!(await turnstilePasses(env, body?.turnstile)))
		return json(403, { error: "challenge_failed" });
	// Lowercased, so one person's address is one Account however they type it.
	const email = emailAddress(body?.email)?.toLowerCase();
	if (!email) return json(400, { error: "invalid_request" });
	const code = newCode();
	const now = clock.now();
	await sweep(env, now);
	// One statement stores the code and counts it, so two requests at once cannot both pass
	// a limit. Over either limit the row is left as it was and nothing comes back.
	const stored = await env.DB.prepare(
		`INSERT INTO auth_codes (email_key, code_hash, expires_at, tries, window_start, window_count, day_start, day_count)
		 VALUES (?1, ?2, ?3, 0, ?4, 1, ?4, 1)
		 ON CONFLICT (email_key) DO UPDATE SET
		   code_hash = excluded.code_hash,
		   expires_at = excluded.expires_at,
		   tries = 0,
		   window_start = CASE WHEN auth_codes.window_start <= ?4 - ?5 THEN ?4 ELSE auth_codes.window_start END,
		   window_count = CASE WHEN auth_codes.window_start <= ?4 - ?5 THEN 1 ELSE auth_codes.window_count + 1 END,
		   day_start = CASE WHEN auth_codes.day_start <= ?4 - ?7 THEN ?4 ELSE auth_codes.day_start END,
		   day_count = CASE WHEN auth_codes.day_start <= ?4 - ?7 THEN 1 ELSE auth_codes.day_count + 1 END
		 WHERE (auth_codes.window_start <= ?4 - ?5 OR auth_codes.window_count < ?6)
		   AND (auth_codes.day_start <= ?4 - ?7 OR auth_codes.day_count < ?8)
		 RETURNING email_key`,
	)
		.bind(
			await keyed(env, email),
			await keyed(env, code),
			now + CODE_TTL_MS,
			now,
			WINDOW_MS,
			CODES_PER_WINDOW,
			DAY_MS,
			CODES_PER_DAY,
		)
		.first();
	if (!stored) return json(429, { error: "rate_limited" });
	await sendMail(env, {
		to: email,
		subject: `${code} is your Speeedy code`,
		text: `${code}\n\nEnter this code in Speeedy to sign in. It works once, for 10 minutes.\n\nIf you did not ask for it, ignore this email.`,
	});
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
	const body = (await readJson(request)) as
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
	await sweep(env, now);
	const emailKey = await keyed(env, email);
	// A matching, live code is used up in the same statement that checks it, so two
	// requests cannot both spend it.
	const used = await env.DB.prepare(
		`UPDATE auth_codes SET code_hash = NULL, expires_at = NULL
		 WHERE email_key = ?1 AND code_hash = ?2 AND expires_at > ?3
		 RETURNING email_key`,
	)
		.bind(emailKey, await keyed(env, code), now)
		.first();
	if (!used) {
		// A wrong try counts against the live code; the fifth kills it.
		await env.DB.prepare(
			`UPDATE auth_codes SET
			   tries = tries + 1,
			   code_hash = CASE WHEN tries + 1 >= ?2 THEN NULL ELSE code_hash END,
			   expires_at = CASE WHEN tries + 1 >= ?2 THEN NULL ELSE expires_at END
			 WHERE email_key = ?1 AND code_hash IS NOT NULL`,
		)
			.bind(emailKey, TRIES_PER_CODE)
			.run();
		return json(400, { error: "wrong_code" });
	}
	const account = await env.DB.prepare(
		`INSERT INTO auth_accounts (id, email, created_at) VALUES (?1, ?2, ?3)
		 ON CONFLICT (email) DO UPDATE SET email = excluded.email
		 RETURNING id`,
	)
		.bind(crypto.randomUUID(), email, now)
		.first<{ id: string }>();
	const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
	await env.DB.prepare(
		`INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface)
		 VALUES (?1, ?2, ?3, ?3, ?4)`,
	)
		.bind(await sessionId(token), account?.id, now, surface)
		.run();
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

/** `/api/auth/<action>`: the auth module's routes. */
export async function handleAuth(
	request: Request,
	env: Env,
	_ctx: ExecutionContext,
	action: string | undefined,
): Promise<Response> {
	if (request.method !== "POST")
		return json(405, { error: "method_not_allowed" }, { allow: "POST" });
	if (action === "code") return sendCode(request, env);
	if (action === "verify") return verify(request, env);
	return notFound();
}
