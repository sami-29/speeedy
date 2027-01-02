import { env as workerEnv } from "cloudflare:workers";
import { SURFACES, type Surface, TURNSTILE_ACTION } from "@speeedy/contracts";
import { HAD_PLUS } from "./billing/history";
import { readJson } from "./body";
import { emailAddress, mailboxForm } from "./email";
import { sendMail } from "./mail";
import { json, notFound } from "./respond";
import { refuseCrossSite } from "./same-site";

const MAX_BODY_BYTES = 4096;
const CODE_TTL_MS = 10 * 60 * 1000;
/** Codes per address: 3 in any 15-minute window, 10 a day. */
const WINDOW_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CODES_PER_DAY = 10;
/** Sign-in code mails a day to one mailbox, however its address is spelled (`mailboxForm`). */
const MAILBOX_CODES_PER_DAY = 20;
/**
 * Email-change mails a day to one mailbox. Counted apart from sign-in, because asking for one
 * needs only a Sign-in and no Turnstile: on the sign-in cap, two throwaway Accounts could use
 * up a victim's sign-in codes every day.
 */
const MAILBOX_CHANGES_PER_DAY = 10;
/** Wrong tries that kill a code. */
const TRIES_PER_CODE = 5;
const CODE = /^\d{6}$/;
/** The one cookie Speeedy itself sets: a Sign-in, for a year from its last use. */
const SESSION_COOKIE = "__Host-speeedy_session";
const SESSION_MAX_AGE_S = 365 * 24 * 60 * 60;
/** How long an Account that never paid or used AI is kept. */
const UNPAID_ACCOUNT_MS = 7 * DAY_MS;
/** How long the old address's link can undo an email change. */
const REVERT_MS = 7 * DAY_MS;
/** A link's token: 32 random bytes in base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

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
 * a Sign-in a year from its last use and an old address's undo link 7 days. Free Accounts
 * expire after 12 months of inactivity, or after 7 days if never used for AI or Plus.
 */
export async function sweepAuth(env: Env, now: number): Promise<void> {
	await env.DB.batch([
		// Billing holds the Account until it has dealt with any checkout or ended Plus.
		// Narrow the search by index, then check the calendar anniversary in UTC. Keep
		// the milliseconds and use February 28 for a Sign-in last used on February 29.
		env.DB.prepare(
			`DELETE FROM auth_accounts WHERE (
			   (created_at <= ?1 AND used_ai = 0 AND plus_cleared_at IS NULL AND trial_cleared_at IS NULL)
			   OR (last_sign_in_at <= ?2
			     AND unixepoch(last_sign_in_at / 1000, 'unixepoch', '+1 year', 'floor') * 1000
			       + last_sign_in_at % 1000 <= ?3)
			 )
			 AND NOT EXISTS (SELECT 1 FROM ai_actions ai
			   WHERE ai.account_id = auth_accounts.id AND ai.state = 'pending' AND ai.lease_until > ?3)
			 AND NOT EXISTS (SELECT 1 FROM billing_entitlements b
			   WHERE b.account_id = auth_accounts.id AND ${HAD_PLUS})
			 AND NOT EXISTS (SELECT 1 FROM billing_customers c
			   WHERE c.account_id = auth_accounts.id)`,
		).bind(now - UNPAID_ACCOUNT_MS, now - 365 * DAY_MS, now),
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
		env.DB.prepare(
			"DELETE FROM auth_email_reverts WHERE expires_at <= ?1",
		).bind(now),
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
	const counted = await countSend(env, [
		await mailboxRow(env, email, "sign-in"),
		{ key: await keyed(env, email) },
	]);
	if (!counted) return json(429, { error: "rate_limited" });
	const { code } = counted;
	const mailed = await sendMail(env, {
		to: email,
		subject: `${code} is your Speeedy code`,
		text: `${code}\n\nEnter this code in Speeedy to sign in. It works once, for 10 minutes.\n\nIf you did not ask for it, ignore this email.`,
	});
	if (!mailed) {
		await giveBack(env, counted.rows);
		return json(502, { error: "mail_failed" });
	}
	return json(200, { ok: true });
}

/** How many sends a row takes: 3 in any 15 minutes when `windowed`, and `perDay` a day. */
interface Limits {
	windowed: boolean;
	perDay: number;
}

const PER_ADDRESS: Limits = { windowed: true, perDay: CODES_PER_DAY };

/**
 * A row in `auth_codes` that a send counts against. With `live` false the send is counted and
 * timed the same, but no code is kept: nothing can pass for it.
 */
interface CodeLimitRow {
	key: string;
	live?: boolean;
	limits?: Limits;
}

/** A send counted on a row: what `giveBack` needs to take it off again. */
interface CountedSend {
	key: string;
	sentAt: number;
	hash: string | null;
}

/**
 * The row that caps one purpose's mail to one mailbox: every spelling of an address that
 * `mailboxForm` folds together shares it. Sign-in and email change each have their own, so
 * neither can use up the other's. It only counts sends; it never keeps a code or picks an
 * Account. The space in its key cannot be in an address, so the key never meets an
 * address's row.
 */
async function mailboxRow(
	env: Env,
	email: string,
	purpose: "sign-in" | "change",
): Promise<CodeLimitRow> {
	const form = mailboxForm(email);
	return purpose === "sign-in"
		? {
				key: await keyed(env, `mailbox ${form}`),
				live: false,
				limits: { windowed: false, perDay: MAILBOX_CODES_PER_DAY },
			}
		: {
				key: await keyed(env, `mailbox-change ${form}`),
				live: false,
				limits: { windowed: false, perDay: MAILBOX_CHANGES_PER_DAY },
			};
}

/**
 * Makes a new code and counts one send of it on each of `rows`, in order, or on none: when a
 * row is over its limits, the rows already counted are given back and null comes back. The
 * live row goes last, so a refused send never replaces the code a reader is waiting on. A
 * sign-in row's key is the keyed address; an email change has its own rows (`changeKey`), so
 * neither purpose's code passes the other, or uses up the other's allowance. When the mail
 * does not go out, `giveBack` takes the send off every row again.
 */
async function countSend(
	env: Env,
	rows: CodeLimitRow[],
): Promise<{ code: string; rows: CountedSend[] } | null> {
	const code = newCode();
	const hash = await keyed(env, code);
	const counted: CountedSend[] = [];
	for (const row of rows) {
		const receipt = await storeCode(env, row, hash);
		if (!receipt) {
			await giveBack(env, counted);
			return null;
		}
		counted.push(receipt);
	}
	return { code, rows: counted };
}

/**
 * Counts a send on `row`, keeping the code's keyed hash when the row is live, or returns null
 * when the row is over its limits (`PER_ADDRESS` unless it says otherwise).
 */
async function storeCode(
	env: Env,
	{ key, live = true, limits = PER_ADDRESS }: CodeLimitRow,
	codeHash: string,
): Promise<CountedSend | null> {
	const hash = live ? codeHash : null;
	const now = clock.now();
	// One statement stores the code and counts it, so two requests at once cannot both pass
	// a limit. The row keeps the times of the last three codes: a fourth may go out once the
	// oldest of them is 15 minutes old, unless the row has no such window. Over either limit
	// the row is left as it was and nothing comes back.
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
		 WHERE (?8 = 0 OR auth_codes.sent_3 IS NULL OR auth_codes.sent_3 <= ?4 - ?5)
		   AND (auth_codes.day_start <= ?4 - ?6 OR auth_codes.day_count < ?7)
		 RETURNING email_key`,
	)
		.bind(
			key,
			hash,
			hash ? now + CODE_TTL_MS : null,
			now,
			WINDOW_MS,
			DAY_MS,
			limits.perDay,
			limits.windowed ? 1 : 0,
		)
		.first();
	return stored ? { key, sentAt: now, hash } : null;
}

/**
 * Takes sends back off their rows, for mail that did not go out: each row's day count drops by
 * one, the send's time leaves the row's last three, and its code is cleared, so nothing can
 * pass for a code that never arrived. One statement a row, so two requests at once cannot
 * both take the same send back. Sends counted on the row since are left as they are: their
 * times and their code stay. A row whose day has started again since the send keeps its new
 * count, which never held this send.
 */
async function giveBack(env: Env, counted: CountedSend[]): Promise<void> {
	if (counted.length === 0) return;
	// The send pushed the row's oldest time out of the last three. It went out only because
	// that time was empty or more than 15 minutes old, so an empty slot counts the same. A row
	// left with no time gets `sent_1` 0, as if its last send were long ago; the sweep deletes
	// it. SQLite reads every column here as it was before this statement.
	await env.DB.batch(
		counted.map(({ key, sentAt, hash }) =>
			env.DB.prepare(
				`UPDATE auth_codes SET
				   code_hash = CASE WHEN code_hash IS ?3 THEN NULL ELSE code_hash END,
				   expires_at = CASE WHEN code_hash IS ?3 THEN NULL ELSE expires_at END,
				   tries = CASE WHEN code_hash IS ?3 THEN 0 ELSE tries END,
				   sent_1 = CASE WHEN sent_1 = ?2 THEN COALESCE(sent_2, 0) ELSE sent_1 END,
				   sent_2 = CASE WHEN sent_1 = ?2 OR sent_2 = ?2 THEN sent_3 ELSE sent_2 END,
				   sent_3 = CASE WHEN sent_1 = ?2 OR sent_2 = ?2 OR sent_3 = ?2 THEN NULL ELSE sent_3 END,
				   day_count = day_count - 1
				 WHERE email_key = ?1 AND day_start <= ?2 AND day_count > 0`,
			).bind(key, sentAt, hash),
		),
	);
}

/**
 * `POST /api/auth/email-code`: a code to the address a signed-in Account wants to move to.
 * An address another Account owns gets the same answer and a notice instead of a code, so the
 * form cannot tell anyone which addresses have an Account (an Account means Plus).
 */
async function sendEmailChangeCode(
	request: Request,
	env: Env,
): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { email?: unknown }
		| undefined;
	const [byIp, byAccount] = await Promise.all([
		env.AUTH_LIMITER.limit({ key: ipOf(request) }),
		env.AUTH_LIMITER.limit({ key: `account:${signedIn.account.id}` }),
	]);
	if (!byIp.success || !byAccount.success)
		return json(429, { error: "rate_limited" });
	const email = emailAddress(body?.email)?.toLowerCase();
	if (!email) return json(400, { error: "invalid_request" });
	if (email === signedIn.account.email)
		return json(400, { error: "same_email" });
	const id = signedIn.account.id;
	const taken = await accountWith(env, email);
	const counted = await countSend(env, [
		// The Account's own allowance across every address it tries, kept in D1 because the
		// limiter counts per Cloudflare location. Its row keeps no code.
		{ key: await keyed(env, `change-cap ${id}`), live: false },
		await mailboxRow(env, email, "change"),
		// A taken address's row counts and times its sends as a free one's does, but keeps no
		// code, so its limits and its answer are the same and nothing can pass for it.
		{ key: await changeKey(env, id, email), live: !taken },
	]);
	if (!counted) return json(429, { error: "rate_limited" });
	const { code } = counted;
	const mailed = await sendMail(
		env,
		taken
			? {
					to: email,
					subject: "Someone tried to move a Speeedy Account to this address",
					text: "Someone signed in to another Speeedy Account tried to move it to this address. This address already has its own Account, so nothing changed.\n\nIf it was you, sign in with this address instead.",
				}
			: {
					to: email,
					subject: `${code} is your Speeedy email-change code`,
					text: `${code}\n\nEnter this code in Speeedy to change the email address of your Speeedy Account to this one. It works once, for 10 minutes.\n\nIf you did not ask for it, ignore this email.`,
				},
	);
	if (!mailed) {
		await giveBack(env, counted.rows);
		return json(502, { error: "mail_failed" });
	}
	return json(200, { ok: true }, { "set-cookie": signedIn.cookie });
}

/**
 * The row of the code that moves Account `accountId` to `email`, and only that Account. The
 * spaces in its key, as in the Account's `change-cap` key, cannot be in an address, so no
 * sign-in row can share it.
 */
const changeKey = (env: Env, accountId: string, email: string) =>
	keyed(env, `change ${accountId} ${email}`);

/** What auth tells the rest of the Worker when an Account's address changes. */
export interface EmailChanged {
	/**
	 * Statements written in the change's own transaction, so neither is kept without the
	 * other. Each must do nothing unless Account `accountId` has `email` by then: the change
	 * itself may not go through.
	 */
	statements(
		accountId: string,
		email: string,
		now: number,
	): D1PreparedStatement[];
	/** Runs after the change is committed and answered. */
	after(accountId: string, email: string): Promise<void>;
}

const NOTHING_ELSE: EmailChanged = {
	statements: () => [],
	after: async () => {},
};

/**
 * Runs `emailChanged.after` once the answer is out, never able to fail it. What must not be
 * lost is already in the change's transaction; the line is fixed and carries no address.
 */
function afterEmailChange(
	ctx: ExecutionContext,
	emailChanged: EmailChanged,
	accountId: string,
	email: string,
): void {
	ctx.waitUntil(
		emailChanged.after(accountId, email).catch(() => {
			console.error("auth: the follow-up to an email change failed", {
				account: accountId,
			});
		}),
	);
}

/**
 * `POST /api/auth/email-verify`: the code from the new address moves the Account to it. Every
 * other Sign-in ends; this browser, which just proved both, gets a fresh one. The old address
 * is told first, and nothing changes if it cannot be, so a stolen Sign-in cannot move the
 * Account away unnoticed. The notice carries a link that undoes the change (`revertEmail`).
 */
async function verifyEmailChange(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	emailChanged: EmailChanged,
): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	if (!(await env.VERIFY_LIMITER.limit({ key: ipOf(request) })).success)
		return json(429, { error: "rate_limited" });
	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { email?: unknown; code?: unknown }
		| undefined;
	const email = emailAddress(body?.email)?.toLowerCase();
	const code = body?.code;
	if (!email || typeof code !== "string" || !CODE.test(code))
		return json(400, { error: "invalid_request" });
	const now = clock.now();
	const { account } = signedIn;
	if (
		!(await claimCode(env, await changeKey(env, account.id, email), code, now))
	)
		return json(400, { error: "wrong_code" });
	if (await accountWith(env, email)) return json(409, { error: "email_taken" });
	// The notice leaves the new address out: whoever reads the old mailbox learns that it
	// changed, not where the reader went. The token rides in the fragment, which no server
	// or Referer sees.
	const revert = newToken();
	const link = `${new URL(request.url).origin}/account/email-revert#${revert}`;
	const told = await sendMail(env, {
		to: account.email,
		subject: "Your Speeedy email address changed",
		text: `The email address of your Speeedy Account was changed. Every device was signed out except the one that made the change.\n\nIf you did not do this, open this link within 7 days. It puts the Account back on this address and signs every device out:\n\n${link}\n\nThen write to privacy@speeedy.app.`,
	});
	if (!told) return json(502, { error: "mail_failed" });
	const surface = await env.DB.prepare(
		"SELECT surface FROM auth_sessions WHERE id = ?1",
	)
		.bind(signedIn.signInId)
		.first<{ surface: Surface }>();
	const token = newToken();
	const fresh = await sessionId(token);
	let moved: D1Result[];
	try {
		// One transaction: if the address was taken since the code went out, nothing changes.
		// Each statement also needs this browser's Sign-in to be alive, so a Sign-in ended while
		// this request ran cannot finish the change.
		moved = await env.DB.batch([
			env.DB.prepare(
				`UPDATE auth_accounts SET email = ?2 WHERE id = ?1
				 AND EXISTS (SELECT 1 FROM auth_sessions WHERE id = ?3 AND account_id = ?1)`,
			).bind(account.id, email, signedIn.signInId),
			env.DB.prepare(
				`INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface)
				 SELECT ?1, id, ?3, ?3, ?4 FROM auth_accounts WHERE id = ?2 AND email = ?5`,
			).bind(fresh, account.id, now, surface?.surface ?? "web", email),
			env.DB.prepare(
				`DELETE FROM auth_sessions WHERE account_id = ?1 AND id != ?2
				 AND EXISTS (SELECT 1 FROM auth_accounts WHERE id = ?1 AND email = ?3)`,
			).bind(account.id, fresh, email),
			env.DB.prepare(
				`INSERT INTO auth_email_reverts (id, account_id, old_email, created_at, expires_at)
				 SELECT ?1, id, ?2, ?3, ?4 FROM auth_accounts WHERE id = ?5 AND email = ?6`,
			).bind(
				await keyed(env, `revert:${revert}`),
				account.email,
				now,
				now + REVERT_MS,
				account.id,
				email,
			),
			...emailChanged.statements(account.id, email, now),
		]);
	} catch (error) {
		if (await accountWith(env, email))
			return json(409, { error: "email_taken" });
		throw error;
	}
	if (!moved[0]?.meta.changes) return json(401, { error: "signed_out" });
	// After the answer: the change is made, and this browser's new cookie must reach it.
	afterEmailChange(ctx, emailChanged, account.id, email);
	return json(200, { ok: true }, { "set-cookie": sessionCookie(token) });
}

/**
 * `POST /api/auth/email-revert`: the link from the old address's notice puts the Account back
 * on that address and ends every Sign-in, the one that moved it included. It needs no
 * Sign-in: whoever moved the Account may hold them all. Using a link also kills every later
 * link of the Account, so a thief who moved it twice cannot undo the owner's undo; a later
 * link never kills an earlier one. Only an empty Account made on the old address since
 * the link can be deleted to make room.
 */
async function revertEmail(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	emailChanged: EmailChanged,
): Promise<Response> {
	if (!(await env.VERIFY_LIMITER.limit({ key: ipOf(request) })).success)
		return json(429, { error: "rate_limited" });
	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { token?: unknown }
		| undefined;
	const token = body?.token;
	if (typeof token !== "string" || !TOKEN.test(token))
		return json(400, { error: "invalid_link" });
	const id = await keyed(env, `revert:${token}`);
	const revert = await env.DB.prepare(
		`SELECT r.account_id, r.old_email, r.created_at, a.email AS leaving
		 FROM auth_email_reverts r JOIN auth_accounts a ON a.id = r.account_id
		 WHERE r.id = ?1 AND r.expires_at > ?2`,
	)
		.bind(id, clock.now())
		.first<{
			account_id: string;
			old_email: string;
			created_at: number;
			leaving: string;
		}>();
	if (!revert) return json(400, { error: "invalid_link" });
	const now = clock.now();
	const live = "EXISTS (SELECT 1 FROM auth_email_reverts WHERE id = ?2)";
	let undone: D1Result[];
	try {
		// One transaction, and each statement needs the link's row: two uses of one link
		// cannot both get through.
		undone = await env.DB.batch([
			// The link proves the old mailbox, but must never erase another reader's use.
			env.DB.prepare(
				`DELETE FROM auth_accounts WHERE email = ?3 AND created_at > ?4 AND id != ?1
				 AND used_ai = 0 AND plus_cleared_at IS NULL AND trial_cleared_at IS NULL
				 AND NOT EXISTS (SELECT 1 FROM billing_entitlements b
				   WHERE b.account_id = auth_accounts.id AND ${HAD_PLUS})
				 AND NOT EXISTS (SELECT 1 FROM billing_customers c
				   WHERE c.account_id = auth_accounts.id)
				 AND ${live}`,
			).bind(revert.account_id, id, revert.old_email, revert.created_at),
			env.DB.prepare(
				`UPDATE auth_accounts SET email = ?3 WHERE id = ?1 AND ${live}`,
			).bind(revert.account_id, id, revert.old_email),
			env.DB.prepare(
				`DELETE FROM auth_sessions WHERE account_id = ?1 AND ${live}`,
			).bind(revert.account_id, id),
			env.DB.prepare(
				"DELETE FROM auth_email_reverts WHERE account_id = ?1 AND created_at >= ?2",
			).bind(revert.account_id, revert.created_at),
			...emailChanged.statements(revert.account_id, revert.old_email, now),
		]);
	} catch (error) {
		// An Account that paid, or was made before this link, took the old address meanwhile;
		// the link stays for privacy@ to use.
		if (await accountWith(env, revert.old_email))
			return json(409, { error: "email_taken" });
		throw error;
	}
	if (!undone[1]?.meta.changes) return json(400, { error: "invalid_link" });
	afterEmailChange(ctx, emailChanged, revert.account_id, revert.old_email);
	// The address the Account leaves is told, without where it went: if the old mailbox was
	// the stolen one, its owner learns of it. Never able to fail or hold up the undo.
	if (revert.leaving !== revert.old_email)
		ctx.waitUntil(
			sendMail(env, {
				to: revert.leaving,
				subject: "Your Speeedy email address was changed back",
				text: "The email address of your Speeedy Account was changed back to the one it had before, with the link sent there. Every device was signed out.\n\nIf you did not do this, write to privacy@speeedy.app.",
			}).catch(() => false),
		);
	return json(200, { ok: true });
}

const accountWith = async (env: Env, email: string) =>
	(await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE email = ?1")
		.bind(email)
		.first()) !== null;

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

/** Tells the browser to drop the session cookie. Device data is the app's, and stays. */
export const CLEARED_COOKIE = `${SESSION_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`;

async function verify(request: Request, env: Env): Promise<Response> {
	if (!(await env.VERIFY_LIMITER.limit({ key: ipOf(request) })).success)
		return json(429, { error: "rate_limited" });
	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { email?: unknown; code?: unknown; surface?: unknown; adult?: unknown }
		| undefined;
	const email = emailAddress(body?.email)?.toLowerCase();
	const code = body?.code;
	const surface = body?.surface;
	const adult = body?.adult;
	if (
		!email ||
		typeof code !== "string" ||
		!CODE.test(code) ||
		!SURFACES.includes(surface as Surface) ||
		(adult !== undefined && typeof adult !== "boolean")
	)
		return json(400, { error: "invalid_request" });
	const now = clock.now();
	const rowKey = await keyed(env, email);
	const token = newToken();
	if (adult === true) {
		if (!(await claimCode(env, rowKey, code, now)))
			return json(400, { error: "wrong_code" });
		// One batch is one transaction: the sweep cannot delete the Account between the two.
		// Keeps the date of the first 18+ confirmation if the Account already had one.
		await env.DB.batch([
			env.DB.prepare(
				`INSERT INTO auth_accounts (id, email, created_at, adult_at) VALUES (?1, ?2, ?3, ?3)
				 ON CONFLICT (email) DO UPDATE SET adult_at = COALESCE(auth_accounts.adult_at, excluded.adult_at)`,
			).bind(crypto.randomUUID(), email, now),
			env.DB.prepare(
				`INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface)
				 SELECT ?1, id, ?3, ?3, ?4 FROM auth_accounts WHERE email = ?2`,
			).bind(await sessionId(token), email, now, surface),
		]);
		return json(200, { ok: true }, { "set-cookie": sessionCookie(token) });
	}
	// Ordinary sign-in sends no 18+ tick. Existing Accounts sign in and consume the code;
	// a right code for an email with no Account yet answers `adult_required` without using
	// up the code so the reader can confirm 18+ and send the same code again. Wrong guesses
	// always count against the 5-try limit and never reveal whether an Account exists.
	const codeHash = await keyed(env, code);
	const [sessionInsert, codeCheck] = await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface)
			 SELECT ?1, a.id, ?3, ?3, ?4
			 FROM auth_accounts a
			 WHERE a.email = ?2
			   AND EXISTS (
			     SELECT 1 FROM auth_codes c
			     WHERE c.email_key = ?5
			       AND c.code_hash = ?6
			       AND c.expires_at > ?3
			       AND c.tries < ?7
			   )
			 RETURNING id`,
		).bind(
			await sessionId(token),
			email,
			now,
			surface,
			rowKey,
			codeHash,
			TRIES_PER_CODE,
		),
		env.DB.prepare(
			`UPDATE auth_codes SET
			   tries = CASE
			     WHEN code_hash = ?2 AND NOT EXISTS (SELECT 1 FROM auth_accounts WHERE email = ?5)
			       THEN tries
			     ELSE tries + 1
			   END,
			   last_try_matched = (code_hash = ?2),
			   code_hash = CASE
			     WHEN (code_hash = ?2 AND EXISTS (SELECT 1 FROM auth_accounts WHERE email = ?5))
			       OR (code_hash != ?2 AND tries + 1 >= ?4)
			       THEN NULL
			     ELSE code_hash
			   END,
			   expires_at = CASE
			     WHEN (code_hash = ?2 AND EXISTS (SELECT 1 FROM auth_accounts WHERE email = ?5))
			       OR (code_hash != ?2 AND tries + 1 >= ?4)
			       THEN NULL
			     ELSE expires_at
			   END
			 WHERE email_key = ?1 AND code_hash IS NOT NULL AND expires_at > ?3 AND tries < ?4
			 RETURNING last_try_matched`,
		).bind(rowKey, codeHash, now, TRIES_PER_CODE, email),
	]);
	if ((sessionInsert?.results?.length ?? 0) === 1)
		return json(200, { ok: true }, { "set-cookie": sessionCookie(token) });
	const matched =
		(codeCheck?.results?.[0] as { last_try_matched?: number } | undefined)
			?.last_try_matched === 1;
	return json(400, { error: matched ? "adult_required" : "wrong_code" });
}

const newToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/**
 * Whether `code` is the live code in row `rowKey`, using it up if so. Each guess claims one of
 * the code's tries in the same statement that compares it, so guesses arriving together still
 * get 5 between them. A right guess uses the code up; the fifth try kills it either way.
 */
async function claimCode(
	env: Env,
	rowKey: string,
	code: string,
	now: number,
): Promise<boolean> {
	// SET reads the row as it was before this statement.
	const tried = await env.DB.prepare(
		`UPDATE auth_codes SET
		   tries = tries + 1,
		   last_try_matched = (code_hash = ?2),
		   code_hash = CASE WHEN code_hash = ?2 OR tries + 1 >= ?4 THEN NULL ELSE code_hash END,
		   expires_at = CASE WHEN code_hash = ?2 OR tries + 1 >= ?4 THEN NULL ELSE expires_at END
		 WHERE email_key = ?1 AND code_hash IS NOT NULL AND expires_at > ?3 AND tries < ?4
		 RETURNING last_try_matched`,
	)
		.bind(rowKey, await keyed(env, code), now, TRIES_PER_CODE)
		.first<{ last_try_matched: number }>();
	return tried?.last_try_matched === 1;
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
	/** This browser's Sign-in: its row's id. */
	signInId: string;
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
	// Check and renew together. The Account's 12 months start at this exact use,
	// even if this request signs out and deletes the session immediately afterwards.
	const row = await workerEnv.DB.prepare(
		`UPDATE auth_sessions SET last_used_at = MAX(last_used_at, ?2)
		 WHERE id = ?1 AND last_used_at > ?3
		 RETURNING account_id AS id, (SELECT email FROM auth_accounts WHERE id = account_id) AS email`,
	)
		.bind(id, now, now - SESSION_MAX_AGE_S * 1000)
		.first<{ id: string; email: string }>();
	if (!row) return null;
	return {
		account: { id: row.id, email: row.email },
		signInId: id,
		cookie: sessionCookie(token),
	};
}

/**
 * `POST /api/auth/sign-out`: ends one of the Account's Sign-ins by its id, or this browser's
 * when there is no id (or it is this one). Another Account's Sign-in is never touched.
 */
async function signOut(request: Request, env: Env): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { id?: unknown }
		| undefined;
	const id = body?.id;
	if (id !== undefined && typeof id !== "string")
		return json(400, { error: "invalid_request" });
	const target = id ?? signedIn.signInId;
	await env.DB.prepare(
		"DELETE FROM auth_sessions WHERE id = ?1 AND account_id = ?2",
	)
		.bind(target, signedIn.account.id)
		.run();
	return target === signedIn.signInId
		? json(200, { ok: true }, { "set-cookie": CLEARED_COOKIE })
		: json(200, { ok: true }, { "set-cookie": signedIn.cookie });
}

/** `POST /api/auth/sign-out-everywhere`: ends every Sign-in of the Account, this one too. */
async function signOutEverywhere(
	request: Request,
	env: Env,
): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	await env.DB.prepare("DELETE FROM auth_sessions WHERE account_id = ?1")
		.bind(signedIn.account.id)
		.run();
	return json(200, { ok: true }, { "set-cookie": CLEARED_COOKIE });
}

/** `GET /api/auth/sign-ins`: the Account's Sign-ins for the account page, newest use first. */
async function listSignIns(request: Request, env: Env): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const { results } = await env.DB.prepare(
		`SELECT id, surface, last_used_at FROM auth_sessions
		 WHERE account_id = ?1 ORDER BY last_used_at DESC`,
	)
		.bind(signedIn.account.id)
		.all<{ id: string; surface: Surface; last_used_at: number }>();
	return json(
		200,
		{
			email: signedIn.account.email,
			signIns: results.map((row) => ({
				id: row.id,
				surface: row.surface,
				lastUsedAt: row.last_used_at,
				current: row.id === signedIn.signInId,
			})),
		},
		{ "set-cookie": signedIn.cookie },
	);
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
	ctx: ExecutionContext,
	action: string | undefined,
	emailChanged: EmailChanged = NOTHING_ELSE,
): Promise<Response> {
	if (action === "sign-ins")
		return request.method === "GET"
			? listSignIns(request, env)
			: json(405, { error: "method_not_allowed" }, { allow: "GET" });
	if (request.method !== "POST")
		return json(405, { error: "method_not_allowed" }, { allow: "POST" });
	const refused = refuseCrossSite(request);
	if (refused) return refused;
	if (action === "code") return sendCode(request, env);
	if (action === "verify") return verify(request, env);
	if (action === "sign-out") return signOut(request, env);
	if (action === "email-code") return sendEmailChangeCode(request, env);
	if (action === "email-verify")
		return verifyEmailChange(request, env, ctx, emailChanged);
	if (action === "email-revert")
		return revertEmail(request, env, ctx, emailChanged);
	if (action === "sign-out-everywhere") return signOutEverywhere(request, env);
	return notFound();
}
