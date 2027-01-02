import {
	createExecutionContext,
	createScheduledController,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { TURNSTILE_ACTION } from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { clock, requireSession } from "../src/auth";
import { runDailyLifecycle } from "../src/lifecycle";
import { network } from "./network";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

interface Mail {
	from: unknown;
	to: unknown;
	subject: string;
	text?: string;
	html?: string;
}

let sent: Mail[];
/** Mail the fake provider was handed but did not deliver. */
let undelivered: Mail[];
let turnstilePasses: boolean;
let mailFails: boolean;
/** While set, the fake provider holds every message until it settles. */
let mailHeld: Promise<void> | undefined;
/** Messages the fake provider is holding. */
let waiting = 0;
/** What siteverify reports about where the token was made. */
let turnstileSays: { hostname: string; action: string };
let seq = 0;

// A fresh address and IP for each test, so one test's limits never reach another.
const fresh = () => {
	seq += 1;
	return {
		email: `reader${seq}@example.com`,
		// A prefix of its own: a suffix added for a second IP cannot match another test's IP.
		ip: `10.${seq}.0.0`,
	};
};

const fakeEmail = {
	async send(message: Mail) {
		if (mailHeld) {
			waiting += 1;
			await mailHeld;
			waiting -= 1;
		}
		if (mailFails) {
			undelivered.push(message);
			throw new Error(`cannot deliver to ${String(message.to)}`);
		}
		sent.push(message);
		return { messageId: `m${sent.length}` };
	},
};

const MINUTE = 60 * 1000;
const START = Date.UTC(2026, 11, 7, 9, 0);

/** Sets the time auth reads. */
const clockAt = (ms: number) => {
	vi.spyOn(clock, "now").mockReturnValue(ms);
};

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
	sent = [];
	undelivered = [];
	turnstilePasses = true;
	mailFails = false;
	mailHeld = undefined;
	waiting = 0;
	turnstileSays = { hostname: "speeedy.app", action: TURNSTILE_ACTION };
	network.use(
		http.post(SITEVERIFY, () =>
			HttpResponse.json(
				turnstilePasses
					? { success: true, ...turnstileSays }
					: { success: false, "error-codes": ["invalid-input-response"] },
			),
		),
	);
});

let calls = 0;
/** An IP no other call uses, so the per-IP limits only meet tests that pass their own. */
const nextIp = () => {
	calls += 1;
	return `203.0.${calls % 256}.${Math.floor(calls / 256)}`;
};

async function post(
	action: string,
	body: unknown,
	{
		ip = nextIp(),
		cookie,
		bindings,
	}: { ip?: string; cookie?: string; bindings?: Record<string, unknown> } = {},
): Promise<Response> {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		"cf-connecting-ip": ip,
		origin: "https://speeedy.app",
	};
	if (cookie) headers.cookie = cookie;
	const request = new Request(`https://speeedy.app/api/auth/${action}`, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
	const ctx = createExecutionContext();
	const response = await worker.fetch(
		request as Request<unknown, IncomingRequestCfProperties>,
		{ ...env, EMAIL: fakeEmail as unknown as SendEmail, ...bindings } as Env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return response;
}

const sendCode = (email: string, ip: string) =>
	post("code", { email, turnstile: "token" }, { ip });

const codeIn = (mail: Mail | undefined) =>
	/\b(\d{6})\b/.exec(mail?.subject ?? "")?.[1];

describe("send-code (ticket 46)", () => {
	it("emails a 6-digit code in the subject line", async () => {
		const { email, ip } = fresh();
		const response = await sendCode(email, ip);
		expect(response.status).toBe(200);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.to).toBe(email);
		expect(sent[0]?.from).toBe(env.MAIL_FROM);
		expect(codeIn(sent[0])).toMatch(/^\d{6}$/);
	});
	it("replaces the old code with a new one: only the latest works", async () => {
		const { email, ip } = fresh();
		await sendCode(email, ip);
		const first = codeIn(sent[0]);
		await sendCode(email, `${ip}0`);
		const latest = codeIn(sent[1]);
		expect(sent).toHaveLength(2);
		if (first !== latest) {
			const stale = await post("verify", {
				email,
				code: first,
				surface: "web",
			});
			expect(stale.status).toBe(400);
		}
		const current = await post("verify", {
			email,
			code: latest,
			surface: "web",
			adult: true,
		});
		expect(current.status).toBe(200);
	});
});

const signIn = async (email: string, ip: string) => {
	await sendCode(email, ip);
	return post(
		"verify",
		{ email, code: codeIn(sent.at(-1)), surface: "web", adult: true },
		{ ip },
	);
};

describe("input (ticket 46)", () => {
	it("refuses a malformed address and emails no one", async () => {
		for (const email of [
			"",
			"no-at-sign",
			"a@b",
			`${"x".repeat(250)}@example.com`,
			42,
		]) {
			const { ip } = fresh();
			const response = await post(
				"code",
				{ email, turnstile: "token" },
				{ ip },
			);
			expect(response.status, String(email)).toBe(400);
		}
		expect(sent).toHaveLength(0);
	});

	it("treats an address the same however it is typed", async () => {
		const { email, ip } = fresh();
		await sendCode(`  ${email.toUpperCase()} `, ip);
		const response = await post("verify", {
			email: ` ${email.toUpperCase()}`,
			code: codeIn(sent.at(-1)),
			surface: "pwa",
			adult: true,
		});
		expect(response.status).toBe(200);
		const session = await requireSession(requestWith(cookieFrom(response)));
		expect(session?.account.email).toBe(email);
	});

	it("refuses a sign-in from a surface it does not know, and keeps the code", async () => {
		const { email, ip } = fresh();
		await sendCode(email, ip);
		const code = codeIn(sent.at(-1));
		const odd = await post("verify", {
			email,
			code,
			surface: "desktop",
			adult: true,
		});
		expect(odd.status).toBe(400);
		expect(odd.headers.get("set-cookie")).toBeNull();
		expect(
			(await post("verify", { email, code, surface: "twa", adult: true }))
				.status,
		).toBe(200);
	});
});

describe("send-code does not reveal Accounts (ticket 46)", () => {
	it("answers and emails the same whether or not an Account exists", async () => {
		const known = fresh();
		await signIn(known.email, known.ip);
		const stranger = fresh();

		const shape = async (email: string, ip: string) => {
			const response = await sendCode(email, `${ip}9`);
			const mail = sent.at(-1);
			const code = codeIn(mail) ?? "";
			return {
				status: response.status,
				body: await response.text(),
				headers: [...response.headers].filter(([name]) => name !== "date"),
				subject: mail?.subject.replace(code, "CODE"),
				text: mail?.text?.replace(code, "CODE"),
				html: mail?.html,
			};
		};
		expect(await shape(known.email, known.ip)).toEqual(
			await shape(stranger.email, stranger.ip),
		);
	});
});

describe("send-code limits (ticket 46)", () => {
	it("sends at most 3 codes per 15 minutes to one address", async () => {
		const { email, ip } = fresh();
		for (const n of [1, 2, 3])
			expect((await sendCode(email, `${ip}${n}`)).status).toBe(200);
		const fourth = await sendCode(email, `${ip}4`);
		expect(fourth.status).toBe(429);
		expect(sent).toHaveLength(3);
	});

	it("counts the 15 minutes back from each request, not from the first code", async () => {
		const { email, ip } = fresh();
		const at = (minutes: number, n: number) => {
			clockAt(START + minutes * MINUTE);
			return sendCode(email, `${ip}${n}`);
		};
		expect((await at(0, 1)).status).toBe(200);
		expect((await at(14, 2)).status).toBe(200);
		expect((await at(14, 3)).status).toBe(200);
		// The first code is now more than 15 minutes old: two in the window, so one more.
		expect((await at(15.1, 4)).status).toBe(200);
		expect((await at(16, 5)).status).toBe(429);
		// 15 minutes after the two at minute 14, there is room again.
		expect((await at(29.1, 6)).status).toBe(200);
	});

	it("takes at most 2 code requests a minute from one IP", async () => {
		const ip = "192.0.2.46";
		expect((await sendCode(fresh().email, ip)).status).toBe(200);
		expect((await sendCode(fresh().email, ip)).status).toBe(200);
		expect((await sendCode(fresh().email, ip)).status).toBe(429);
		expect(sent).toHaveLength(2);
	});

	it("takes at most 10 sign-in tries a minute from one IP", async () => {
		const ip = "192.0.2.47";
		const { email } = fresh();
		for (let n = 1; n <= 10; n++) {
			const response = await post(
				"verify",
				{ email, code: "000000", surface: "web" },
				{ ip },
			);
			expect(response.status, `try ${n}`).toBe(400);
		}
		const eleventh = await post(
			"verify",
			{ email, code: "000000", surface: "web" },
			{ ip },
		);
		expect(eleventh.status).toBe(429);
	});

	it("takes only a Turnstile token made on this site for signing in", async () => {
		const { email, ip } = fresh();
		turnstileSays = { hostname: "other.example", action: TURNSTILE_ACTION };
		expect((await sendCode(email, `${ip}1`)).status).toBe(403);
		turnstileSays = { hostname: "speeedy.app", action: "newsletter" };
		expect((await sendCode(email, `${ip}2`)).status).toBe(403);
		expect(sent).toHaveLength(0);
	});

	it("says plainly when the email cannot go out, without the address", async () => {
		const { email, ip } = fresh();
		mailFails = true;
		const logged = vi.spyOn(console, "error");
		const response = await sendCode(email, ip);
		expect(response.status).toBe(502);
		expect(await response.json()).toEqual({ error: "mail_failed" });
		expect(JSON.stringify(logged.mock.calls)).not.toContain(email);
	});

	it("sends nothing unless Turnstile passes", async () => {
		const { email, ip } = fresh();
		turnstilePasses = false;
		expect((await sendCode(email, ip)).status).toBe(403);
		turnstilePasses = true;
		expect((await post("code", { email }, { ip: `${ip}1` })).status).toBe(403);
		expect(sent).toHaveLength(0);
	});

	it("sends at most 10 codes a day to one address, then again the next day", async () => {
		const { email, ip } = fresh();
		let at = START;
		for (let n = 1; n <= 10; n++) {
			if (n > 1 && (n - 1) % 3 === 0) at += 16 * MINUTE;
			clockAt(at);
			expect((await sendCode(email, `${ip}${n}`)).status, `code ${n}`).toBe(
				200,
			);
		}
		clockAt(at + 16 * MINUTE);
		expect((await sendCode(email, `${ip}11`)).status).toBe(429);
		expect(sent).toHaveLength(10);
		clockAt(START + 24 * 60 * MINUTE + MINUTE);
		expect((await sendCode(email, `${ip}12`)).status).toBe(200);
	});
});

describe("verify (ticket 46)", () => {
	it("signs in with the emailed code through one HttpOnly cookie lasting a year", async () => {
		const { email, ip } = fresh();
		const response = await signIn(email, ip);
		expect(response.status).toBe(200);
		const cookie = response.headers.get("set-cookie") ?? "";
		expect(cookie).toMatch(/^__Host-speeedy_session=[A-Za-z0-9_-]{40,};/);
		const attributes = cookie.split("; ").slice(1);
		expect(attributes.sort()).toEqual(
			[
				"HttpOnly",
				"Max-Age=31536000",
				"Path=/",
				"SameSite=Lax",
				"Secure",
			].sort(),
		);
	});
});

/** The cookie a browser sends back after this sign-in response. */
const cookieFrom = (response: Response) =>
	(response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

const requestWith = (cookie: string) =>
	new Request("https://speeedy.app/api/sync/pull", { headers: { cookie } });

describe("codes (ticket 46)", () => {
	it("works for 10 minutes and not after", async () => {
		const early = fresh();
		clockAt(START);
		await sendCode(early.email, early.ip);
		clockAt(START + 10 * MINUTE - 1000);
		const inTime = await post("verify", {
			email: early.email,
			code: codeIn(sent.at(-1)),
			surface: "web",
			adult: true,
		});
		expect(inTime.status).toBe(200);

		const late = fresh();
		clockAt(START);
		await sendCode(late.email, late.ip);
		clockAt(START + 10 * MINUTE + 1000);
		const tooLate = await post("verify", {
			email: late.email,
			code: codeIn(sent.at(-1)),
			surface: "web",
		});
		expect(tooLate.status).toBe(400);
		expect(tooLate.headers.get("set-cookie")).toBeNull();
	});

	it("dies after 5 wrong tries, and survives 4", async () => {
		const wrongTries = async (email: string, n: number) => {
			const right = codeIn(sent.at(-1)) ?? "";
			const wrong = String((Number(right) + 1) % 1_000_000).padStart(6, "0");
			for (let i = 0; i < n; i++) {
				const response = await post("verify", {
					email,
					code: wrong,
					surface: "web",
				});
				expect(response.status).toBe(400);
			}
			return post("verify", {
				email,
				code: right,
				surface: "web",
				adult: true,
			});
		};
		const four = fresh();
		await sendCode(four.email, four.ip);
		expect((await wrongTries(four.email, 4)).status).toBe(200);

		const five = fresh();
		await sendCode(five.email, five.ip);
		expect((await wrongTries(five.email, 5)).status).toBe(400);
	});

	it("checks no more than 5 guesses, even when they all arrive at once", async () => {
		const { email, ip } = fresh();
		await sendCode(email, ip);
		const right = codeIn(sent.at(-1)) ?? "";
		const wrong = (n: number) =>
			String((Number(right) + n) % 1_000_000).padStart(6, "0");
		// 30 wrong guesses from 30 addresses, then the right one, all in flight together. The
		// test leans on order: workerd runs every request on one thread through the same awaits,
		// so the right guess, sent last, reaches D1 last. Measured 2026-12-07: green in 101 of
		// 101 runs; with compare-then-count put back, the right guess got in on 40 of 40 bursts.
		// No order-free version can catch this bug, which is about order (issue 98).
		const guesses = [
			...Array.from({ length: 30 }, (_, n) => wrong(n + 1)),
			right,
		];
		const responses = await Promise.all(
			guesses.map((code) => post("verify", { email, code, surface: "web" })),
		);
		expect(responses.map((r) => r.status)).toEqual(guesses.map(() => 400));
	});

	it("signs no one in from a form or a page on another site", async () => {
		const { email, ip } = fresh();
		await sendCode(email, ip);
		const body = JSON.stringify({
			email,
			code: codeIn(sent.at(-1)),
			surface: "web",
			adult: true,
		});
		const attempt = async (headers: Record<string, string>) => {
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new Request("https://speeedy.app/api/auth/verify", {
					method: "POST",
					headers: { "cf-connecting-ip": "192.0.2.48", ...headers },
					body,
				}) as Request<unknown, IncomingRequestCfProperties>,
				{ ...env, EMAIL: fakeEmail as unknown as SendEmail },
				ctx,
			);
			await waitOnExecutionContext(ctx);
			return response;
		};
		const form = await attempt({
			"content-type": "text/plain",
			origin: "https://speeedy.app",
		});
		expect(form.status).toBe(415);
		const foreignOrigins: Record<string, string>[] = [
			{ origin: "https://evil.example" },
			{},
		];
		for (const origin of foreignOrigins) {
			const foreign = await attempt({
				"content-type": "application/json",
				...origin,
			});
			expect(foreign.status, JSON.stringify(origin)).toBe(403);
			expect(foreign.headers.get("set-cookie")).toBeNull();
		}
		expect(form.headers.get("set-cookie")).toBeNull();
		// The code was not spent by the refused requests.
		expect(
			(
				await attempt({
					"content-type": "application/json",
					origin: "https://speeedy.app",
				})
			).status,
		).toBe(200);
	});

	it("works once", async () => {
		const { email, ip } = fresh();
		await sendCode(email, ip);
		const code = codeIn(sent.at(-1));
		expect(
			(await post("verify", { email, code, surface: "web", adult: true }))
				.status,
		).toBe(200);
		expect(
			(await post("verify", { email, code, surface: "web", adult: true }))
				.status,
		).toBe(400);
	});
});

describe("auth.requireSession (ticket 46)", () => {
	it("knows the Account behind a signed-in device's cookie", async () => {
		const { email, ip } = fresh();
		const signedIn = await signIn(email, ip);
		const cookie = cookieFrom(signedIn);
		const session = await requireSession(requestWith(`theme=x; ${cookie}`));
		expect(session?.account.email).toBe(email);
		// The caller sends this back, so the browser keeps the cookie a year from now.
		expect(session?.cookie).toBe(signedIn.headers.get("set-cookie"));
	});

	it("knows no one from a missing, unknown or forged cookie", async () => {
		expect(await requireSession(requestWith(""))).toBeNull();
		expect(
			await requireSession(
				requestWith("__Host-speeedy_session=not-a-real-token"),
			),
		).toBeNull();
		expect(
			await requireSession(requestWith("speeedy_session=x; other=y")),
		).toBeNull();
	});

	it("lasts a year from the last use, and each use starts the year again", async () => {
		const DAY = 24 * 60 * MINUTE;
		const { email, ip } = fresh();
		clockAt(START);
		const cookie = cookieFrom(await signIn(email, ip));

		clockAt(START + 364 * DAY);
		expect(await requireSession(requestWith(cookie))).not.toBeNull();

		clockAt(START + 364 * DAY + 364 * DAY);
		expect(await requireSession(requestWith(cookie))).not.toBeNull();

		clockAt(START + 728 * DAY + 365 * DAY + MINUTE);
		expect(await requireSession(requestWith(cookie))).toBeNull();
	});
});

async function recordQuiz(
	accountId: string,
	state: "pending" | "used" | "refunded",
) {
	await env.DB.prepare(
		`INSERT INTO ai_actions (id, account_id, kind, period_key, state, created_at, lease_until)
		 VALUES (?1, ?1, 'quiz', 'cal:2026-12', 'pending', ?2, ?3)`,
	)
		.bind(accountId, START, START + MINUTE)
		.run();
	if (state !== "pending")
		await env.DB.prepare("UPDATE ai_actions SET state = ?2 WHERE id = ?1")
			.bind(accountId, state)
			.run();
}

describe("retention (ticket 46)", () => {
	const DAY = 24 * 60 * MINUTE;
	const sweepAt = (ms: number) =>
		worker.scheduled(
			createScheduledController({ scheduledTime: ms, cron: "* * * * *" }),
			env,
		);

	it("keeps an address's recent codes counted when its day ends", async () => {
		const { email, ip } = fresh();
		const at = async (ms: number, n: number) => {
			clockAt(ms);
			return (await sendCode(email, `${ip}${n}`)).status;
		};
		expect(await at(START, 1)).toBe(200);
		expect(await at(START + DAY - 2 * MINUTE, 2)).toBe(200);
		expect(await at(START + DAY - MINUTE, 3)).toBe(200);
		await post("verify", {
			email,
			code: codeIn(sent.at(-1)),
			surface: "web",
			adult: true,
		});
		await sweepAt(START + DAY + MINUTE);
		expect(await at(START + DAY + 2 * MINUTE, 4)).toBe(200);
		// Three codes in the last 15 minutes, across the day's end.
		expect(await at(START + DAY + 3 * MINUTE, 5)).toBe(429);
	});

	it("keeps only a completed AI use past day seven, even after the daily job prunes it", async () => {
		clockAt(START);
		const accounts: string[] = [];
		for (const state of ["used", "refunded", "pending"] as const) {
			const cookie = await signInOn(fresh().email, "web");
			const session = await requireSession(requestWith(cookie));
			if (!session) throw new Error("sign-in failed");
			const id = session.account.id;
			await recordQuiz(id, state);
			accounts.push(id);
		}
		const kept = () =>
			Promise.all(
				accounts.map((id) =>
					env.DB.prepare("SELECT id FROM auth_accounts WHERE id = ?1")
						.bind(id)
						.first("id"),
				),
			);
		await sweepAt(START + 7 * DAY - 1);
		expect(await kept()).toEqual(accounts);
		await sweepAt(START + 7 * DAY);
		expect(await kept()).toEqual([accounts[0], null, null]);
		await runDailyLifecycle(env, START + 91 * DAY);
		expect(
			await env.DB.prepare("SELECT 1 FROM ai_actions WHERE account_id = ?1")
				.bind(accounts[0])
				.first(),
		).toBeNull();
		await sweepAt(START + 92 * DAY);
		expect(await kept()).toEqual([accounts[0], null, null]);
	});

	it.each(["sign-out", "expiry"])(
		"counts 12 months from the last use across %s and a leap day",
		async (end) => {
			clockAt(START);
			const cookie = await signInOn(fresh().email, "web");
			const session = await requireSession(requestWith(cookie));
			if (!session) throw new Error("sign-in failed");
			const id = session.account.id;
			await recordQuiz(id, "used");
			const exists = () =>
				env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
					.bind(id)
					.first();

			// Two uses on the same day. The last one sets the exact deadline.
			const last = Date.UTC(2027, 4, 1, 9, 0, 0, 123);
			clockAt(last - MINUTE);
			expect(await requireSession(requestWith(cookie))).not.toBeNull();
			clockAt(last);
			if (end === "sign-out") {
				expect((await post("sign-out", {}, { cookie })).status).toBe(200);
			} else {
				expect(await requireSession(requestWith(cookie))).not.toBeNull();
			}
			await runDailyLifecycle(env, last + 365 * DAY);
			expect(
				await env.DB.prepare(
					"SELECT 1 FROM auth_sessions WHERE account_id = ?1",
				)
					.bind(id)
					.first(),
			).toBeNull();
			const anniversary = Date.UTC(2028, 4, 1, 9, 0, 0, 123);
			await sweepAt(anniversary - 1);
			expect(await exists()).not.toBeNull();
			await sweepAt(anniversary);
			expect(await exists()).toBeNull();
		},
	);

	it("maps a leap-day last use (Feb 29) to Feb 28 the next year, and uses the latest Sign-in across devices rather than AI rows", async () => {
		// 1. Feb 29 -> Feb 28 anniversary edge.
		const leapDay = Date.UTC(2028, 1, 29, 9, 0, 0, 456);
		clockAt(leapDay);
		const leapCookie = await signInOn(fresh().email, "web");
		const leapSession = await requireSession(requestWith(leapCookie));
		if (!leapSession) throw new Error("sign-in failed");
		await recordQuiz(leapSession.account.id, "used");
		const leapExists = () =>
			env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(leapSession.account.id)
				.first();
		const feb28NextYear = Date.UTC(2029, 1, 28, 9, 0, 0, 456);
		await sweepAt(feb28NextYear - 1);
		expect(await leapExists()).not.toBeNull();
		await sweepAt(feb28NextYear);
		expect(await leapExists()).toBeNull();

		// 2. Two devices + AI row pruned at 90 days: 12 months count from the latest Sign-in,
		//    never from the AI row or the earlier expired Sign-in.
		const day0 = Date.UTC(2027, 0, 15, 10, 0, 0, 0);
		clockAt(day0);
		const { email } = fresh();
		const device1 = await signInOn(email, "web");
		const first = await requireSession(requestWith(device1));
		if (!first) throw new Error("sign-in failed");
		const id = first.account.id;
		await recordQuiz(id, "used");

		// Prune the AI row at day 91.
		await runDailyLifecycle(env, day0 + 91 * DAY);
		expect(
			await env.DB.prepare("SELECT 1 FROM ai_actions WHERE account_id = ?1")
				.bind(id)
				.first(),
		).toBeNull();

		// Second device signs in at day 180; device 1 is never used again and expires at day 365.
		const day180 = Date.UTC(2027, 6, 14, 10, 0, 0, 0);
		clockAt(day180);
		const device2 = await signInOn(email, "twa");
		expect(await requireSession(requestWith(device2))).not.toBeNull();

		// 12 months after day 0 (and after AI use): device 1 is gone, Account still stays.
		await sweepAt(Date.UTC(2028, 0, 15, 10, 0, 0, 0));
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(id)
				.first(),
		).not.toBeNull();
		expect(
			await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM auth_sessions WHERE account_id = ?1",
			)
				.bind(id)
				.first("n"),
		).toBe(1);

		// 12 months after device 2's last use: Account finally expires.
		const day180PlusYear = Date.UTC(2028, 6, 14, 10, 0, 0, 0);
		await sweepAt(day180PlusYear - 1);
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(id)
				.first(),
		).not.toBeNull();
		await sweepAt(day180PlusYear);
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(id)
				.first(),
		).toBeNull();
	});

	it("deletes an Account that never paid or used AI 7 days after it was made", async () => {
		const { email, ip } = fresh();
		clockAt(START);
		const cookie = cookieFrom(await signIn(email, ip));

		clockAt(START + 7 * DAY - 1);
		await sweepAt(START + 7 * DAY - 1);
		expect(await requireSession(requestWith(cookie))).not.toBeNull();

		clockAt(START + 7 * DAY);
		await sweepAt(START + 7 * DAY);
		expect(await requireSession(requestWith(cookie))).toBeNull();

		// The address can make a new Account.
		const again = await signIn(email, `${ip}1`);
		expect(
			(await requireSession(requestWith(cookieFrom(again))))?.account.email,
		).toBe(email);
	});
});

describe("cookies (ticket 46)", () => {
	it("no Worker response sets a cookie other than the session cookie", async () => {
		const { email, ip } = fresh();
		const responses: Response[] = [
			await sendCode(email, ip),
			await post("verify", { email, code: "000000", surface: "web" }),
			await signIn(fresh().email, fresh().ip),
			await post("code", { email: "bad" }, { ip: `${ip}1` }),
			await post("nothing-here", {}),
		];
		for (const path of [
			"/api/e",
			"/api/flags",
			"/api/newsletter",
			"/api/plan",
			"/api/billing/checkout",
			"/api/billing/portal",
			"/api/billing/webhook/polar",
			"/api/x",
			"/",
		]) {
			for (const method of ["GET", "POST"]) {
				const ctx = createExecutionContext();
				responses.push(
					await worker.fetch(
						new Request(`https://speeedy.app${path}`, {
							method,
							headers: {
								"content-type": "application/json",
								"cf-connecting-ip": "192.0.2.99",
							},
							body: method === "POST" ? "{}" : undefined,
						}),
						{ ...env, EMAIL: fakeEmail as unknown as SendEmail },
						ctx,
					),
				);
				await waitOnExecutionContext(ctx);
			}
		}
		const cookies = responses.flatMap((r) => r.headers.getSetCookie());
		expect(cookies.length).toBeGreaterThan(0);
		for (const cookie of cookies)
			expect(cookie).toMatch(/^__Host-speeedy_session=/);
	});
});

async function get(action: string, cookie?: string): Promise<Response> {
	const headers: Record<string, string> = { "cf-connecting-ip": nextIp() };
	if (cookie) headers.cookie = cookie;
	const ctx = createExecutionContext();
	const response = await worker.fetch(
		new Request(`https://speeedy.app/api/auth/${action}`, {
			headers,
		}) as Request<unknown, IncomingRequestCfProperties>,
		{ ...env, EMAIL: fakeEmail as unknown as SendEmail },
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return response;
}

/** Signs `email` in once more, on `surface`; returns that Sign-in's cookie. */
async function signInOn(email: string, surface: string): Promise<string> {
	const ip = nextIp();
	await sendCode(email, ip);
	const response = await post(
		"verify",
		{ email, code: codeIn(sent.at(-1)), surface, adult: true },
		{ ip },
	);
	return cookieFrom(response);
}

interface SignInRow {
	id: string;
	surface: string;
	lastUsedAt: number;
	current: boolean;
}

const signInsOf = async (cookie: string) =>
	(await (await get("sign-ins", cookie)).json()) as {
		email: string;
		signIns: SignInRow[];
	};

describe("the account page's Sign-ins (ticket 47)", () => {
	it("lists the Account's Sign-ins, newest use first, marking this one, and no one else's", async () => {
		const { email } = fresh();
		clockAt(START);
		const laptop = await signInOn(email, "web");
		clockAt(START + MINUTE);
		const phone = await signInOn(email, "twa");
		await signInOn(fresh().email, "web");

		clockAt(START + 2 * MINUTE);
		const answer = await signInsOf(laptop);
		expect(answer.email).toBe(email);
		expect(
			answer.signIns.map(({ surface, lastUsedAt, current }) => ({
				surface,
				lastUsedAt,
				current,
			})),
		).toEqual([
			{ surface: "web", lastUsedAt: START + 2 * MINUTE, current: true },
			{ surface: "twa", lastUsedAt: START + MINUTE, current: false },
		]);
		clockAt(START + 3 * MINUTE);
		expect((await signInsOf(phone)).signIns.map((s) => s.current)).toEqual([
			true,
			false,
		]);
	});

	it("answers 401 to a browser that is not signed in", async () => {
		const response = await get("sign-ins");
		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "signed_out" });
	});
});

describe("signing out (ticket 47)", () => {
	const clears = (response: Response) =>
		expect(response.headers.get("set-cookie")).toMatch(
			/^__Host-speeedy_session=; Max-Age=0; Path=\/; Secure; HttpOnly; SameSite=Lax$/,
		);

	it("ends another of the Account's Sign-ins by its id, and leaves this one", async () => {
		const { email } = fresh();
		const laptop = await signInOn(email, "web");
		const phone = await signInOn(email, "twa");
		const phoneId = (await signInsOf(phone)).signIns.find((s) => s.current)?.id;
		const response = await post(
			"sign-out",
			{ id: phoneId },
			{ cookie: laptop },
		);
		expect(response.status).toBe(200);
		expect(await requireSession(requestWith(phone))).toBeNull();
		expect(await requireSession(requestWith(laptop))).not.toBeNull();
	});

	it("cannot end another Account's Sign-in", async () => {
		const mine = await signInOn(fresh().email, "web");
		const theirs = await signInOn(fresh().email, "web");
		const theirId = (await signInsOf(theirs)).signIns[0]?.id;
		await post("sign-out", { id: theirId }, { cookie: mine });
		expect(await requireSession(requestWith(theirs))).not.toBeNull();
	});

	it("signs this browser out and removes its cookie", async () => {
		const { email } = fresh();
		const here = await signInOn(email, "web");
		const other = await signInOn(email, "pwa");
		const response = await post("sign-out", {}, { cookie: here });
		expect(response.status).toBe(200);
		clears(response);
		expect(await requireSession(requestWith(here))).toBeNull();
		expect(await requireSession(requestWith(other))).not.toBeNull();
	});

	it("signs out everywhere, this browser included", async () => {
		const { email } = fresh();
		const here = await signInOn(email, "web");
		const other = await signInOn(email, "twa");
		const bystander = await signInOn(fresh().email, "web");
		const response = await post("sign-out-everywhere", {}, { cookie: here });
		expect(response.status).toBe(200);
		clears(response);
		expect(await requireSession(requestWith(here))).toBeNull();
		expect(await requireSession(requestWith(other))).toBeNull();
		expect(await requireSession(requestWith(bystander))).not.toBeNull();
	});

	it("answers 401 to a browser that is not signed in", async () => {
		expect((await post("sign-out", {})).status).toBe(401);
		expect((await post("sign-out-everywhere", {})).status).toBe(401);
	});
});

describe("changing the email address (ticket 47)", () => {
	it("sends a code to the new address", async () => {
		const here = await signInOn(fresh().email, "web");
		const { email: next } = fresh();
		const before = sent.length;
		const response = await post(
			"email-code",
			{ email: next },
			{ cookie: here },
		);
		expect(response.status).toBe(200);
		expect(sent.length).toBe(before + 1);
		expect(sent.at(-1)?.to).toBe(next);
		expect(codeIn(sent.at(-1))).toMatch(/^\d{6}$/);
		expect(sent.at(-1)?.text).toMatch(/change the email address/);
	});

	it("answers an address another Account owns as it answers any other, and sends it a notice, not a code", async () => {
		const here = await signInOn(fresh().email, "web");
		const { email: theirs } = fresh();
		await signInOn(theirs, "web");
		const { email: free } = fresh();
		const toFree = await post("email-code", { email: free }, { cookie: here });
		const before = sent.length;
		const taken = await post("email-code", { email: theirs }, { cookie: here });
		expect(taken.status).toBe(toFree.status);
		expect(await taken.json()).toEqual({ ok: true });
		expect(sent.length).toBe(before + 1);
		const notice = sent.at(-1);
		expect(notice?.to).toBe(theirs);
		expect(notice?.text).toMatch(/tried to move/);
		expect(`${notice?.subject} ${notice?.text}`).not.toMatch(/\d{6}/);
	});

	it("refuses the Account's own address, emailing no one", async () => {
		const { email: mine } = fresh();
		const here = await signInOn(mine, "web");
		const before = sent.length;
		const same = await post(
			"email-code",
			{ email: mine.toUpperCase() },
			{ cookie: here },
		);
		expect(same.status).toBe(400);
		expect(await same.json()).toEqual({ error: "same_email" });
		expect(sent.length).toBe(before);
	});

	it("answers 401 to a browser that is not signed in", async () => {
		expect((await post("email-code", { email: fresh().email })).status).toBe(
			401,
		);
	});
});

describe("confirming the new email address (ticket 47)", () => {
	async function codeFor(cookie: string, email: string) {
		await post("email-code", { email }, { cookie });
		return codeIn(sent.at(-1));
	}

	it("moves the Account to the new address, tells the old one, and keeps only this browser signed in", async () => {
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const other = await signInOn(old, "twa");
		const { email: next } = fresh();
		const code = await codeFor(here, next);
		const response = await post(
			"email-verify",
			{ email: next, code },
			{ cookie: here },
		);
		expect(response.status).toBe(200);
		const renewed = cookieFrom(response);
		expect(renewed).not.toBe(here);
		expect((await requireSession(requestWith(renewed)))?.account.email).toBe(
			next,
		);
		expect(await requireSession(requestWith(here))).toBeNull();
		expect(await requireSession(requestWith(other))).toBeNull();
		const notice = sent.at(-1);
		expect(notice?.to).toBe(old);
		// Whoever reads the old mailbox learns that it changed, not where it went.
		expect(notice?.text).toMatch(/changed/);
		// The undo link works after signing in again too (issue 107): no advice to wait.
		expect(notice?.text).not.toMatch(/sign in again/);
		expect(notice?.text).not.toContain(next);
		// The old address no longer signs in to this Account: it would make a new one.
		await signInOn(old, "web");
		expect((await signInsOf(renewed)).signIns).toHaveLength(1);
	});

	it("changes nothing on a wrong code, or a code sent to another address", async () => {
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const { email: next } = fresh();
		const { email: elsewhere } = fresh();
		const code = await codeFor(here, next);
		const wrong = await post(
			"email-verify",
			{ email: next, code: code === "000000" ? "111111" : "000000" },
			{ cookie: here },
		);
		expect(wrong.status).toBe(400);
		expect(await wrong.json()).toEqual({ error: "wrong_code" });
		const misplaced = await post(
			"email-verify",
			{ email: elsewhere, code },
			{ cookie: here },
		);
		expect(misplaced.status).toBe(400);
		expect((await requireSession(requestWith(here)))?.account.email).toBe(old);
	});

	it("refuses an address that another Account took after the code went out", async () => {
		const here = await signInOn(fresh().email, "web");
		const { email: next } = fresh();
		const code = await codeFor(here, next);
		// Taken between the code and the confirmation, without touching the pending code.
		await env.DB.prepare(
			"INSERT INTO auth_accounts (id, email, created_at) VALUES (?1, ?2, ?3)",
		)
			.bind(crypto.randomUUID(), next, Date.now())
			.run();
		const response = await post(
			"email-verify",
			{ email: next, code },
			{ cookie: here },
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "email_taken" });
		expect(await requireSession(requestWith(here))).not.toBeNull();
	});

	it("answers 401 to a browser that is not signed in", async () => {
		expect(
			(await post("email-verify", { email: fresh().email, code: "123456" }))
				.status,
		).toBe(401);
	});
});

describe("email-change codes after the security gate (ticket 47)", () => {
	/** A limiter that always allows, so the D1 caps are what a test meets. */
	const unlimited = {
		AUTH_LIMITER: { limit: async () => ({ success: true }) },
	};

	it("does not take a sign-in code, and a change code does not sign in", async () => {
		const here = await signInOn(fresh().email, "web");
		const { email: victim, ip } = fresh();
		await sendCode(victim, ip);
		const signInCode = codeIn(sent.at(-1));
		const asChange = await post(
			"email-verify",
			{ email: victim, code: signInCode },
			{ cookie: here },
		);
		expect(asChange.status).toBe(400);

		await post("email-code", { email: victim }, { cookie: here });
		const changeCode = codeIn(sent.at(-1));
		const asSignIn = await post("verify", {
			email: victim,
			code: changeCode,
			surface: "web",
		});
		expect(asSignIn.status).toBe(400);
		// The pending sign-in code was not replaced by the change code.
		const signedIn = await post("verify", {
			email: victim,
			code: signInCode,
			surface: "web",
			adult: true,
		});
		expect(signedIn.status).toBe(200);
	});

	it("shares no row with a sign-in to an address spelled like the change's key", async () => {
		const { email: mine } = fresh();
		const here = await signInOn(mine, "web");
		const account = await env.DB.prepare(
			"SELECT id FROM auth_accounts WHERE email = ?1",
		)
			.bind(mine)
			.first<{ id: string }>();
		const { email: next, ip } = fresh();
		await post("email-code", { email: next }, { cookie: here });
		const changeCode = codeIn(sent.at(-1));
		// A valid address, which a change's key once spelled out in full.
		const crafted = `change:${account?.id}:${next}`;
		expect((await sendCode(crafted, ip)).status).toBe(200);
		const asSignIn = await post("verify", {
			email: crafted,
			code: changeCode,
			surface: "web",
		});
		expect(asSignIn.status).toBe(400);
		const moved = await post(
			"email-verify",
			{ email: next, code: changeCode },
			{ cookie: here },
		);
		expect(moved.status).toBe(200);
	});

	it("works only for the Account that asked for it", async () => {
		const asker = await signInOn(fresh().email, "web");
		const other = await signInOn(fresh().email, "web");
		const { email: next } = fresh();
		await post("email-code", { email: next }, { cookie: asker });
		const code = codeIn(sent.at(-1));
		const response = await post(
			"email-verify",
			{ email: next, code },
			{ cookie: other },
		);
		expect(response.status).toBe(400);
	});

	it("sends one Account at most 3 change codes in 15 minutes, whatever the addresses", async () => {
		const here = await signInOn(fresh().email, "web");
		const statuses: number[] = [];
		for (let i = 0; i < 4; i++)
			statuses.push(
				(
					await post(
						"email-code",
						{ email: fresh().email },
						{ cookie: here, bindings: unlimited },
					)
				).status,
			);
		expect(statuses).toEqual([200, 200, 200, 429]);
	});

	it("gives a taken and a free address the same answers across the Account's day", async () => {
		const DAY = 24 * 60 * MINUTE;
		/** The statuses email-code gives one Account that tries `target` over a day and a bit. */
		async function statusesFor(target: (start: number) => Promise<string>) {
			clockAt(START);
			const here = await signInOn(fresh().email, "web");
			const address = await target(START);
			const ask = async (at: number, email: string) => {
				clockAt(at);
				return (
					await post(
						"email-code",
						{ email },
						{ cookie: here, bindings: unlimited },
					)
				).status;
			};
			// The Account's day starts with some other address.
			const statuses = [await ask(START, fresh().email)];
			// Nine tries at the target, far enough apart for the 15-minute limit.
			for (let i = 0; i < 9; i++)
				statuses.push(
					await ask(START + 60 * MINUTE + i * 16 * MINUTE, address),
				);
			// The Account's day has turned over; the target's own day has not.
			statuses.push(await ask(START + DAY + MINUTE, address));
			statuses.push(await ask(START + DAY + 17 * MINUTE, address));
			return statuses;
		}
		const free = await statusesFor(async () => fresh().email);
		const taken = await statusesFor(async () => {
			const { email } = fresh();
			await signInOn(email, "web");
			return email;
		});
		expect(taken).toEqual(free);
	});

	it("changes nothing unless the old address can be told", async () => {
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const { email: next } = fresh();
		await post("email-code", { email: next }, { cookie: here });
		const code = codeIn(sent.at(-1));
		mailFails = true;
		const response = await post(
			"email-verify",
			{ email: next, code },
			{ cookie: here },
		);
		expect(response.status).toBe(502);
		expect((await requireSession(requestWith(here)))?.account.email).toBe(old);
	});
});

describe("undoing an email change from the old address (issue 104)", () => {
	const linkIn = (mail: Mail | undefined) =>
		/https:\/\/speeedy\.app\/account\/email-revert#([\w-]+)/.exec(
			mail?.text ?? "",
		)?.[1];

	/** Moves the Account signed in at `cookie` to a fresh address; returns the old address's link. */
	async function move(cookie: string) {
		const { email: next } = fresh();
		await post("email-code", { email: next }, { cookie });
		const response = await post(
			"email-verify",
			{ email: next, code: codeIn(sent.at(-1)) },
			{ cookie },
		);
		return { next, renewed: cookieFrom(response), token: linkIn(sent.at(-1)) };
	}

	const accountIdOf = async (cookie: string) =>
		(await requireSession(requestWith(cookie)))?.account.id;

	it("puts the Account back on the old address and signs every device out", async () => {
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const id = await accountIdOf(here);
		const { renewed, token } = await move(here);
		expect(token).toBeDefined();
		const response = await post("email-revert", { token });
		expect(response.status).toBe(200);
		expect(await requireSession(requestWith(renewed))).toBeNull();
		expect(await accountIdOf(await signInOn(old, "web"))).toBe(id);
	});

	it("deletes the empty Account that signing in with the old address made, and puts the owner's back", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const id = await accountIdOf(here);
		const { token } = await move(here);
		// The owner signs in with the old address before opening the link.
		clockAt(START + MINUTE);
		const empty = await signInOn(old, "web");
		const emptyId = await accountIdOf(empty);
		expect(emptyId).not.toBe(id);
		const response = await post("email-revert", { token });
		expect(response.status).toBe(200);
		expect(await requireSession(requestWith(empty))).toBeNull();
		expect(await accountIdOf(await signInOn(old, "web"))).toBe(id);
	});

	it("leaves the Account on the old address alone once it has used AI", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const { token } = await move(await signInOn(old, "web"));
		clockAt(START + MINUTE);
		const taker = await signInOn(old, "web");
		const id = await accountIdOf(taker);
		if (!id) throw new Error("sign-in failed");
		await recordQuiz(id, "used");
		expect((await post("email-revert", { token })).status).toBe(409);
		expect(await accountIdOf(taker)).toBe(id);
	});

	it("leaves the Account on the old address alone if it previously had Plus cleared", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const { token } = await move(await signInOn(old, "web"));
		clockAt(START + MINUTE);
		const taker = await signInOn(old, "web");
		const id = await accountIdOf(taker);
		if (!id) throw new Error("sign-in failed");
		await env.DB.prepare(
			"UPDATE auth_accounts SET plus_cleared_at = ?2 WHERE id = ?1",
		)
			.bind(id, START + MINUTE)
			.run();
		expect((await post("email-revert", { token })).status).toBe(409);
		expect(await accountIdOf(taker)).toBe(id);
	});

	it("changes nothing when an Account that paid has taken the old address since", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const { next, renewed, token } = await move(here);
		clockAt(START + MINUTE);
		const taker = await signInOn(old, "web");
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?2)`,
		)
			.bind(await accountIdOf(taker), START + MINUTE)
			.run();
		const response = await post("email-revert", { token });
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "email_taken" });
		expect((await requireSession(requestWith(renewed)))?.account.email).toBe(
			next,
		);
		expect((await requireSession(requestWith(taker)))?.account.email).toBe(old);
	});

	it("changes nothing when the Account on the old address since has opened a checkout", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const { renewed, token } = await move(await signInOn(old, "web"));
		clockAt(START + MINUTE);
		const taker = await signInOn(old, "web");
		await env.DB.prepare(
			"INSERT INTO billing_customers (account_id, provider, checkout_at) VALUES (?1, 'polar', ?2)",
		)
			.bind(await accountIdOf(taker), START + MINUTE)
			.run();
		expect((await post("email-revert", { token })).status).toBe(409);
		expect(await requireSession(requestWith(taker))).not.toBeNull();
		expect(await requireSession(requestWith(renewed))).not.toBeNull();
	});

	it("deletes the Account on the old address when its Plus never ran", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const id = await accountIdOf(here);
		const { token } = await move(here);
		clockAt(START + MINUTE);
		const empty = await signInOn(old, "web");
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, as_of)
			 VALUES (?1, 'plus', 'ended', 'polar', ?2)`,
		)
			.bind(await accountIdOf(empty), START + MINUTE)
			.run();
		expect((await post("email-revert", { token })).status).toBe(200);
		expect(await requireSession(requestWith(empty))).toBeNull();
		expect(await accountIdOf(await signInOn(old, "web"))).toBe(id);
	});

	it("keeps an Account made before the link that has moved onto the old address", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const { email: elsewhere } = fresh();
		const other = await signInOn(elsewhere, "web");
		clockAt(START + MINUTE);
		const { renewed, token } = await move(await signInOn(old, "web"));
		// The holder of the old mailbox moves their other, older Account onto it.
		clockAt(START + 2 * MINUTE);
		await post("email-code", { email: old }, { cookie: other });
		const onOld = cookieFrom(
			await post(
				"email-verify",
				{ email: old, code: codeIn(sent.at(-1)) },
				{ cookie: other },
			),
		);
		expect((await requireSession(requestWith(onOld)))?.account.email).toBe(old);
		expect((await post("email-revert", { token })).status).toBe(409);
		expect((await requireSession(requestWith(onOld)))?.account.email).toBe(old);
		expect(await requireSession(requestWith(renewed))).not.toBeNull();
	});

	/** The owner's Account, moved twice by a thief: owner → first → second, a minute apart. */
	async function movedTwice() {
		clockAt(START);
		const { email: owner } = fresh();
		const here = await signInOn(owner, "web");
		const id = await accountIdOf(here);
		const first = await move(here);
		clockAt(START + MINUTE);
		const second = await move(first.renewed);
		clockAt(START + 2 * MINUTE);
		return { owner, id, ownersLink: first.token, thiefsLink: second.token };
	}

	it("lets the owner's link undo a later move after the thief uses their own link", async () => {
		const { owner, id, ownersLink, thiefsLink } = await movedTwice();
		expect((await post("email-revert", { token: thiefsLink })).status).toBe(
			200,
		);
		expect((await post("email-revert", { token: ownersLink })).status).toBe(
			200,
		);
		expect(await accountIdOf(await signInOn(owner, "web"))).toBe(id);
	});

	it("kills the thief's later links once the owner's link is used", async () => {
		const { ownersLink, thiefsLink } = await movedTwice();
		expect((await post("email-revert", { token: ownersLink })).status).toBe(
			200,
		);
		expect((await post("email-revert", { token: thiefsLink })).status).toBe(
			400,
		);
	});

	it("expires after 7 days", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const { next, renewed, token } = await move(here);
		clockAt(START + 7 * 24 * 60 * MINUTE);
		const late = await post("email-revert", { token });
		expect(late.status).toBe(400);
		expect((await requireSession(requestWith(renewed)))?.account.email).toBe(
			next,
		);
	});

	it("tells the address the Account leaves, without naming where it went", async () => {
		const { email: old } = fresh();
		const { next, token } = await move(await signInOn(old, "web"));
		const before = sent.length;
		expect((await post("email-revert", { token })).status).toBe(200);
		expect(sent.length).toBe(before + 1);
		const notice = sent.at(-1);
		expect(notice?.to).toBe(next);
		expect(notice?.text).toMatch(/changed back/);
		expect(notice?.text).not.toContain(old);
	});

	it("still undoes the change when that notice cannot be sent", async () => {
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		const id = await accountIdOf(here);
		const { token } = await move(here);
		mailFails = true;
		expect((await post("email-revert", { token })).status).toBe(200);
		mailFails = false;
		expect(await accountIdOf(await signInOn(old, "web"))).toBe(id);
	});

	it("works once", async () => {
		const here = await signInOn(fresh().email, "web");
		const { token } = await move(here);
		expect((await post("email-revert", { token })).status).toBe(200);
		const again = await post("email-revert", { token });
		expect(again.status).toBe(400);
		expect(await again.json()).toEqual({ error: "invalid_link" });
	});

	it("forgets the old address once its link expires", async () => {
		clockAt(START);
		const { email: old } = fresh();
		const here = await signInOn(old, "web");
		// A paying Account, which the unpaid-Account sweep keeps. The move tells its provider.
		network.use(
			http.patch("https://polar.test/v1/customers/external/:id", () =>
				HttpResponse.json({}),
			),
		);
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?2)`,
		)
			.bind(await accountIdOf(here), START)
			.run();
		const { token } = await move(here);
		const held = () =>
			env.DB.prepare("SELECT 1 FROM auth_email_reverts WHERE old_email = ?1")
				.bind(old)
				.first();
		const sweepAt = (ms: number) =>
			worker.scheduled(
				createScheduledController({ scheduledTime: ms, cron: "* * * * *" }),
				env,
			);
		clockAt(START + 7 * 24 * 60 * MINUTE - MINUTE);
		await sweepAt(START + 7 * 24 * 60 * MINUTE - MINUTE);
		expect(await held()).not.toBeNull();
		clockAt(START + 7 * 24 * 60 * MINUTE);
		await sweepAt(START + 7 * 24 * 60 * MINUTE);
		expect(await held()).toBeNull();
		expect(token).toBeDefined();
	});
});

describe("a failed code mail uses up nothing (issue 97)", () => {
	/** Ten sends to `email`, far enough apart for the 15-minute limit, from `at` on. */
	async function tenSends(email: string, ip: string, from: number) {
		const statuses: number[] = [];
		let at = from;
		for (let n = 1; n <= 10; n++) {
			if (n > 1 && (n - 1) % 3 === 0) at += 16 * MINUTE;
			clockAt(at);
			statuses.push((await sendCode(email, `${ip}${n}`)).status);
		}
		return statuses;
	}

	it("still sends ten sign-in codes that day after one that failed", async () => {
		const { email, ip } = fresh();
		clockAt(START);
		mailFails = true;
		expect((await sendCode(email, `${ip}0`)).status).toBe(502);
		mailFails = false;
		expect(await tenSends(email, ip, START + MINUTE)).toEqual(
			Array(10).fill(200),
		);
	});

	it("gives back two sends to one address whose mails fail while both are on their way", async () => {
		const { email, ip } = fresh();
		clockAt(START);
		let release = () => {};
		mailHeld = new Promise((resolve) => {
			release = resolve;
		});
		mailFails = true;
		const both = [sendCode(email, `${ip}1`), sendCode(email, `${ip}2`)];
		await vi.waitFor(() => expect(waiting).toBe(2));
		release();
		const failed = await Promise.all(both);
		expect(failed.map((response) => response.status)).toEqual([502, 502]);
		mailHeld = undefined;
		mailFails = false;
		clockAt(START + MINUTE);
		const statuses = [];
		for (const n of [3, 4, 5])
			statuses.push((await sendCode(email, `${ip}${n}`)).status);
		expect(statuses).toEqual([200, 200, 200]);
	});

	it("does not take the code of a sign-in mail that failed", async () => {
		const { email, ip } = fresh();
		mailFails = true;
		expect((await sendCode(email, ip)).status).toBe(502);
		const lost = codeIn(undelivered.at(-1));
		expect(lost).toMatch(/^\d{6}$/);
		const response = await post("verify", {
			email,
			code: lost,
			surface: "web",
		});
		expect(response.status).toBe(400);
	});
	it("still sends an Account three change codes after one whose mail failed", async () => {
		const here = await signInOn(fresh().email, "web");
		const { email: next } = fresh();
		const unlimited = {
			AUTH_LIMITER: { limit: async () => ({ success: true }) },
		};
		const ask = (email: string) =>
			post("email-code", { email }, { cookie: here, bindings: unlimited });
		mailFails = true;
		expect((await ask(next)).status).toBe(502);
		const lost = codeIn(undelivered.at(-1));
		mailFails = false;
		const statuses = [];
		for (const email of [next, next, next])
			statuses.push((await ask(email)).status);
		expect(statuses).toEqual([200, 200, 200]);
		// The code of the failed mail was replaced; it must not have come back either.
		if (lost !== codeIn(sent.at(-1))) {
			const response = await post(
				"email-verify",
				{ email: next, code: lost },
				{ cookie: here },
			);
			expect(response.status).toBe(400);
		}
	});

	it("does not take the code of an email-change mail that failed", async () => {
		const here = await signInOn(fresh().email, "web");
		const { email: next } = fresh();
		mailFails = true;
		expect(
			(await post("email-code", { email: next }, { cookie: here })).status,
		).toBe(502);
		mailFails = false;
		const response = await post(
			"email-verify",
			{ email: next, code: codeIn(undelivered.at(-1)) },
			{ cookie: here },
		);
		expect(response.status).toBe(400);
	});
});

describe("one cap for every spelling of a mailbox (issue 97)", () => {
	/** Twenty spellings of one Gmail mailbox: +tags, dots anywhere, a trailing dot, capitals. */
	const spellings = (local: string) =>
		Array.from({ length: 20 }, (_, i) => {
			if (i % 4 === 0) return `${local}+${i}@gmail.com`;
			if (i % 4 === 1)
				return `${local.slice(0, 1)}${".".repeat(i)}${local.slice(1)}@gmail.com`;
			if (i % 4 === 2) return `${local}${".".repeat(i)}+x@GMail.com`;
			return `${local.toUpperCase()}.+${i}@gmail.com`;
		});

	it("sends 20 codes a day across all spellings of one mailbox, then refuses any of them", async () => {
		const { ip } = fresh();
		const local = `mailbox${seq}`;
		clockAt(START);
		const statuses = [];
		for (const [n, email] of spellings(local).entries())
			statuses.push((await sendCode(email, `${ip}${n}`)).status);
		expect(statuses).toEqual(Array(20).fill(200));
		expect(new Set(sent.map((mail) => mail.to)).size).toBe(20);
		expect((await sendCode(`${local}+new@gmail.com`, `${ip}21`)).status).toBe(
			429,
		);
		expect((await sendCode(`${local}@gmail.com`, `${ip}22`)).status).toBe(429);
		expect(sent).toHaveLength(20);
		// Another mailbox still gets its codes.
		expect((await sendCode(`other${local}@gmail.com`, `${ip}23`)).status).toBe(
			200,
		);
	});
	it("keeps the pending code when the mailbox's cap refuses a send", async () => {
		const { ip } = fresh();
		const local = `pending${seq}`;
		const address = `${local}@gmail.com`;
		clockAt(START);
		expect((await sendCode(address, `${ip}0`)).status).toBe(200);
		const pending = codeIn(sent.at(-1));
		for (const [n, email] of spellings(local).slice(1).entries())
			expect((await sendCode(email, `${ip}${n + 1}`)).status).toBe(200);
		expect((await sendCode(address, `${ip}99`)).status).toBe(429);
		const response = await post("verify", {
			email: address,
			code: pending,
			surface: "web",
			adult: true,
		});
		expect(response.status).toBe(200);
	});
	it("does not count a send the address's own limit refused against the mailbox", async () => {
		const { ip } = fresh();
		const local = `refused${seq}`;
		const [first = "", ...others] = spellings(local);
		clockAt(START);
		for (const n of [1, 2, 3])
			expect((await sendCode(first, `${ip}${n}`)).status).toBe(200);
		for (const n of [4, 5, 6, 7, 8])
			expect((await sendCode(first, `${ip}${n}`)).status).toBe(429);
		const statuses = [];
		for (const [n, email] of others.slice(0, 17).entries())
			statuses.push((await sendCode(email, `${ip}${n + 10}`)).status);
		expect(statuses).toEqual(Array(17).fill(200));
	});

	// Email change needs no Turnstile, so if its mail counted on the sign-in cap, two throwaway
	// Accounts could fill a victim's cap every day and keep them from signing in anywhere new.
	it("keeps email-change mail off the sign-in cap, and caps it at 10 a day of its own", async () => {
		const { ip } = fresh();
		const local = `victim${seq}`;
		const unlimited = {
			AUTH_LIMITER: { limit: async () => ({ success: true }) },
		};
		clockAt(START);
		const accounts = [
			await signInOn(fresh().email, "web"),
			await signInOn(fresh().email, "web"),
		];
		const statuses: number[] = [];
		for (const [n, email] of spellings(local).entries()) {
			// Each Account's 3 in 15 minutes, so the Account's own limits never refuse.
			clockAt(START + Math.floor(n / 6) * 16 * MINUTE);
			const cookie = accounts[n % 2] ?? "";
			statuses.push(
				(await post("email-code", { email }, { cookie, bindings: unlimited }))
					.status,
			);
		}
		expect(statuses).toEqual([...Array(10).fill(200), ...Array(10).fill(429)]);
		expect((await sendCode(`${local}@gmail.com`, `${ip}1`)).status).toBe(200);
	});
});
