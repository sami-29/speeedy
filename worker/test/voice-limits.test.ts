import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { TURNSTILE_ACTION } from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { clock } from "../src/auth";
import { network } from "./network";
import { acceptAll, POSTHOG_CAPTURE_URL } from "./posthog-capture";
import { call, fakeEmail, mail, NOW, SITE, signIn } from "./voice-sign-in";

// Ticket 121: timeouts, long audio, refused calls and late settles.
const MODAL = "https://modal.test/speak";

interface Held {
	/** Settles once Modal has the sentence. */
	asked: Promise<void>;
	/** Lets Modal answer, with these headers. */
	answer: (headers?: Record<string, string>) => void;
	reached: () => void;
	reply: Promise<Record<string, string> | undefined>;
}

/** Sentences Modal holds until the test answers; every other sentence is answered at once. */
let held: Map<string, Held>;
/** How many sentences reached Modal in this test. */
let modalCalls = 0;

function hold(text: string): Held {
	const entry = {} as Held;
	entry.asked = new Promise<void>((resolve) => {
		entry.reached = resolve;
	});
	entry.reply = new Promise((resolve) => {
		entry.answer = resolve;
	});
	held.set(text, entry);
	return entry;
}

function audio(headers: Record<string, string> = { "x-audio-seconds": "1" }) {
	return new HttpResponse(new Uint8Array([9]), {
		status: 200,
		headers: { "content-type": "audio/mp4", ...headers },
	});
}

function speakRequest(
	cookie: string,
	text: string,
	signal?: AbortSignal,
	body: BodyInit = JSON.stringify({ text, voice: "af_heart" }),
) {
	return new Request(`${SITE}/api/voice/speak`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: SITE,
			"sec-fetch-site": "same-origin",
			cookie,
		},
		body,
		signal,
	});
}

/** Starts a `/speak` without waiting for it, as a reader whose request is still running. */
function start(cookie: string, text: string, bindings: object = {}) {
	const ctx = createExecutionContext();
	const response = worker.fetch(
		speakRequest(cookie, text) as Parameters<typeof worker.fetch>[0],
		{ ...env, EMAIL: fakeEmail, ...bindings } as unknown as Env,
		ctx,
	);
	return {
		response,
		done: async () => {
			const res = await response;
			await waitOnExecutionContext(ctx);
			return res;
		},
	};
}

function speak(
	cookie: string,
	text: string,
	bindings?: Record<string, unknown>,
	extra: Record<string, unknown> = {},
) {
	return call("/api/voice/speak", {
		method: "POST",
		cookie,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ text, voice: "af_heart", ...extra }),
		bindings,
	});
}

/** Makes Modal take longer than the Worker waits, for every sentence from here on. */
function timeOutEverySentence() {
	vi.spyOn(AbortSignal, "timeout").mockImplementation(() =>
		AbortSignal.abort(
			new DOMException("The operation timed out.", "TimeoutError"),
		),
	);
}

async function timedOut(accountId: string) {
	return env.DB.prepare(
		"SELECT window_start, seconds FROM voice_timeouts WHERE account_id = ?1",
	)
		.bind(accountId)
		.first<{ window_start: number; seconds: number }>();
}

async function usedSeconds(accountId: string) {
	const row = await env.DB.prepare(
		"SELECT used_seconds FROM voice_usage WHERE account_id = ?1",
	)
		.bind(accountId)
		.first<{ used_seconds: number }>();
	return row?.used_seconds;
}

async function globalUsedSeconds() {
	const row = await env.DB.prepare(
		"SELECT used_seconds FROM voice_global_budget WHERE month = '2026-12'",
	).first<{ used_seconds: number }>();
	return row?.used_seconds;
}

async function placesHeld(accountId: string) {
	const row = await env.DB.prepare(
		"SELECT COUNT(*) AS n FROM voice_places WHERE account_id = ?1",
	)
		.bind(accountId)
		.first<{ n: number }>();
	return row?.n;
}

async function errorOf(res: Response) {
	return ((await res.json()) as { error: string }).error;
}

/** A D1 binding that records every statement the voice module prepares. */
function recordingDb(queries: string[]): D1Database {
	return new Proxy(env.DB, {
		get(target, prop) {
			if (prop === "prepare")
				return (sql: string) => {
					queries.push(sql);
					return target.prepare(sql);
				};
			const value = Reflect.get(target, prop);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

beforeEach(async () => {
	mail.length = 0;
	held = new Map();
	vi.spyOn(clock, "now").mockReturnValue(NOW);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM auth_accounts"),
		env.DB.prepare("DELETE FROM voice_global_budget"),
	]);
	modalCalls = 0;
	network.use(
		http.post(POSTHOG_CAPTURE_URL, () => acceptAll()),
		http.post("https://challenges.cloudflare.com/turnstile/v0/siteverify", () =>
			HttpResponse.json({
				success: true,
				hostname: "speeedy.app",
				action: TURNSTILE_ACTION,
			}),
		),
		http.post(MODAL, async ({ request }) => {
			modalCalls++;
			const { text } = (await request.json()) as { text: string };
			const entry = held.get(text);
			if (!entry) return audio();
			entry.reached();
			return audio(await entry.reply);
		}),
	);
});
afterEach(() => vi.restoreAllMocks());

describe("Voice Worker limits (ticket 121)", () => {
	it("on a timeout releases the Account's reservation and keeps the global charge", async () => {
		const { cookie, accountId } = await signIn("timeout@example.com");
		const timedOut = new AbortController();
		vi.spyOn(AbortSignal, "timeout").mockReturnValue(timedOut.signal);
		// 120 characters at 1x: an estimate of 10 s.
		const text = "a".repeat(120);
		const slow = hold(text);
		const request = start(cookie, text);
		await slow.asked;
		timedOut.abort(
			new DOMException("The operation timed out.", "TimeoutError"),
		);
		const res = await request.done();
		expect(res.status).toBe(504);
		expect(await errorOf(res)).toBe("voice_timeout");
		expect(await usedSeconds(accountId)).toBe(0);
		expect(await placesHeld(accountId)).toBe(0);
		// Modal may still be working on it: the global budget keeps the estimate.
		expect(await globalUsedSeconds()).toBe(10);
		slow.answer();
	});

	it("charges a reported length over 300 s as 300 s, and a missing one at the estimate", async () => {
		const { cookie, accountId } = await signIn("long@example.com");
		const long = hold("Long.");
		const first = start(cookie, "Long.");
		await long.asked;
		long.answer({ "x-audio-seconds": "400" });
		const res = await first.done();
		expect(res.status).toBe(200);
		expect(res.headers.get("x-audio-seconds")).toBe("300");
		expect(await usedSeconds(accountId)).toBe(300);
		expect(await globalUsedSeconds()).toBe(300);

		// "Hello there, reader." at 1x: an estimate of 2 s.
		const bare = hold("Hello there, reader.");
		const second = start(cookie, "Hello there, reader.");
		await bare.asked;
		bare.answer({});
		const unreported = await second.done();
		expect(unreported.status).toBe(200);
		expect(unreported.headers.get("x-audio-seconds")).toBe("2");
		expect(await usedSeconds(accountId)).toBe(302);
		expect(await globalUsedSeconds()).toBe(302);
	});

	// The limiter is keyed by Account, so the session is looked up first: that one read goes
	// through auth's own D1 binding, which `recordingDb` does not see. What this proves is that
	// a refused call does none of the voice module's D1 work.
	it("answers a burst of refused calls from the rate limiter without any of the voice module's D1 work", async () => {
		const { cookie, accountId } = await signIn("burst@example.com");
		const keys: string[] = [];
		const VOICE_LIMITER = {
			limit: async ({ key }: { key: string }) => {
				keys.push(key);
				return { success: keys.length <= 5 };
			},
		};
		// Both of the Account's places are taken by requests Modal is still answering.
		const one = hold("One.");
		const two = hold("Two.");
		const running = [
			start(cookie, "One.", { VOICE_LIMITER }),
			start(cookie, "Two.", { VOICE_LIMITER }),
		];
		await Promise.all([one.asked, two.asked]);

		const outcomes: { error: string; queries: number }[] = [];
		for (let i = 0; i < 10; i++) {
			const queries: string[] = [];
			const res = await speak(cookie, "Refused.", {
				VOICE_LIMITER,
				DB: recordingDb(queries),
			});
			expect(res.status).toBe(429);
			outcomes.push({ error: await errorOf(res), queries: queries.length });
		}
		expect(outcomes.slice(0, 3).map((o) => o.error)).toEqual(
			Array(3).fill("too_many_in_flight"),
		);
		// Not the 5-minute window's `rate_limited`: the two are counted apart.
		expect(outcomes.slice(3)).toEqual(
			Array(7).fill({ error: "too_many_requests", queries: 0 }),
		);
		expect(new Set(keys)).toEqual(new Set([`voice-speak:${accountId}`]));

		one.answer();
		two.answer();
		await Promise.all(running.map((r) => r.done()));
	});

	it("does not let a settle that lands after its lease expired free a newer request's place", async () => {
		const { cookie } = await signIn("late@example.com");
		const first = hold("First.");
		const a = start(cookie, "First.");
		await first.asked;

		// A's lease has run out; B takes a place while A is still settling.
		vi.mocked(clock.now).mockReturnValue(NOW + 31_000);
		const second = hold("Second.");
		const b = start(cookie, "Second.");
		await second.asked;
		first.answer();
		expect((await a.done()).status).toBe(200);

		// B and C hold both places, so D is refused.
		const third = hold("Third.");
		const c = start(cookie, "Third.");
		await third.asked;
		const d = await speak(cookie, "Fourth.");
		expect(d.status).toBe(429);
		expect(await errorOf(d)).toBe("too_many_in_flight");

		second.answer();
		third.answer();
		await Promise.all([b.done(), c.done()]);
	});

	it("lets a leaked place expire 30 s after it was taken while the reader keeps listening", async () => {
		const { cookie } = await signIn("leak@example.com");
		const leaked = hold("Leaked.");
		const a = start(cookie, "Leaked.");
		await leaked.asked;

		vi.mocked(clock.now).mockReturnValue(NOW + 20_000);
		expect((await speak(cookie, "Meanwhile.")).status).toBe(200);
		vi.mocked(clock.now).mockReturnValue(NOW + 29_000);
		const later = hold("Later.");
		const c = start(cookie, "Later.");
		await later.asked;

		// A's own lease is over, though C's started a second ago.
		vi.mocked(clock.now).mockReturnValue(NOW + 31_000);
		expect((await speak(cookie, "Free again.")).status).toBe(200);

		leaked.answer();
		later.answer();
		await Promise.all([a.done(), c.done()]);
	});

	it("settles the place and the reservation when the reader really disconnects", async () => {
		const { cookie, accountId } = await signIn("gone@example.com");
		// The request runs in the Worker's own request context, as in production, so it shares
		// no promise with the test: a promise made here and awaited there would never settle
		// once the reader has gone. Modal and the test meet through these flags instead.
		const modal = { asked: false, answered: false };
		network.use(
			http.post(MODAL, async () => {
				modal.asked = true;
				while (!modal.answered)
					await new Promise((resolve) => setTimeout(resolve, 10));
				return audio({ "x-audio-seconds": "4" });
			}),
		);
		const reader = new AbortController();
		const main = exports as unknown as { default: Fetcher };
		const sent = main.default
			.fetch(speakRequest(cookie, "Leaving.", reader.signal))
			.then(
				() => "answered",
				() => "disconnected",
			);
		await vi.waitFor(() => expect(modal.asked).toBe(true), {
			timeout: 5000,
			interval: 10,
		});
		reader.abort();
		expect(await sent).toBe("disconnected");

		modal.answered = true;
		await vi.waitFor(
			async () => {
				expect(await usedSeconds(accountId)).toBe(4);
				expect(await placesHeld(accountId)).toBe(0);
			},
			{ timeout: 5000, interval: 50 },
		);
		expect(await globalUsedSeconds()).toBe(4);
	});

	// Security M1: a timeout gives the Account back its reservation but keeps the global charge,
	// so timed-out requests are limited on their own.
	describe("timed-out requests", () => {
		it("counts the global charge of each timed-out request against the Account", async () => {
			const { cookie, accountId } = await signIn("counted@example.com");
			timeOutEverySentence();
			vi.mocked(clock.now).mockReturnValue(NOW + 5_000);
			// 120 characters at 1x: 10 s.
			const res = await speak(cookie, "a".repeat(120));
			expect(res.status).toBe(504);
			expect(await timedOut(accountId)).toEqual({
				window_start: NOW + 5_000,
				seconds: 10,
			});
			await speak(cookie, "b".repeat(240));
			expect(await timedOut(accountId)).toEqual({
				window_start: NOW + 5_000,
				seconds: 30,
			});
		});

		it("refuses the Account's requests for the rest of the day once they reach 1,800 s", async () => {
			const { cookie, accountId } = await signIn("too-slow@example.com");
			await env.DB.prepare(
				"INSERT INTO voice_timeouts (account_id, window_start, seconds) VALUES (?1, ?2, 1790)",
			)
				.bind(accountId, NOW - 3_600_000)
				.run();
			timeOutEverySentence();
			// Still under: this one is let through, and takes the count over.
			expect((await speak(cookie, "a".repeat(120))).status).toBe(504);
			vi.mocked(AbortSignal.timeout).mockRestore();
			const calls = modalCalls;

			const refused = await speak(cookie, "Hello there, reader.");
			expect(refused.status).toBe(429);
			expect(await errorOf(refused)).toBe("too_many_timeouts");
			// The window began an hour ago and lasts a day.
			expect(refused.headers.get("retry-after")).toBe(String(23 * 3600));
			expect(modalCalls).toBe(calls);
			expect(await placesHeld(accountId)).toBe(0);
			expect(await usedSeconds(accountId)).toBe(0);

			vi.mocked(clock.now).mockReturnValue(NOW + 23 * 3_600_000);
			expect((await speak(cookie, "Hello there, reader.")).status).toBe(200);
		});

		it("leaves another Account's requests alone", async () => {
			const slow = await signIn("slow-one@example.com");
			const other = await signIn("other-one@example.com");
			await env.DB.prepare(
				"INSERT INTO voice_timeouts (account_id, window_start, seconds) VALUES (?1, ?2, 1800)",
			)
				.bind(slow.accountId, NOW)
				.run();
			expect((await speak(slow.cookie, "Hello.")).status).toBe(429);
			expect((await speak(other.cookie, "Hello.")).status).toBe(200);
		});

		it("starts a new count once a day has passed since the first timeout", async () => {
			const { cookie, accountId } = await signIn("next-day@example.com");
			await env.DB.prepare(
				"INSERT INTO voice_timeouts (account_id, window_start, seconds) VALUES (?1, ?2, 1800)",
			)
				.bind(accountId, NOW - 86_400_000)
				.run();
			timeOutEverySentence();
			expect((await speak(cookie, "a".repeat(120))).status).toBe(504);
			expect(await timedOut(accountId)).toEqual({
				window_start: NOW,
				seconds: 10,
			});
		});

		it("goes with the Account", async () => {
			const { accountId } = await signIn("erased-timeouts@example.com");
			await env.DB.prepare(
				"INSERT INTO voice_timeouts (account_id, window_start, seconds) VALUES (?1, ?2, 10)",
			)
				.bind(accountId, NOW)
				.run();
			await env.DB.prepare("DELETE FROM auth_accounts WHERE id = ?1")
				.bind(accountId)
				.run();
			expect(await timedOut(accountId)).toBeNull();
		});
	});

	// Security L3: the app says which Account it asked under.
	it("refuses a sentence asked under another Account before reserving anything", async () => {
		const { cookie, accountId } = await signIn("asked-as@example.com");
		const refused = await speak(cookie, "Hello.", undefined, {
			account: "someone-else",
		});
		expect(refused.status).toBe(409);
		expect(await errorOf(refused)).toBe("account_changed");
		expect(modalCalls).toBe(0);
		expect(await usedSeconds(accountId)).toBeUndefined();
		expect(await globalUsedSeconds()).toBeUndefined();

		const same = await speak(cookie, "Hello.", undefined, {
			account: accountId,
		});
		expect(same.status).toBe(200);
		// An app open since before the field existed sends none.
		expect((await speak(cookie, "Hello.")).status).toBe(200);
	});

	// Security L4: a late answer must not put an old Account's cookie back.
	it("sets no cookie on a sentence's audio", async () => {
		const { cookie } = await signIn("no-cookie@example.com");
		const res = await speak(cookie, "Hello.");
		expect(res.status).toBe(200);
		expect(res.headers.get("set-cookie")).toBeNull();
	});

	// Security L5: a body held open must not move the lease back in time.
	it("takes the lease from when the body has arrived, not from when the request began", async () => {
		const { cookie, accountId } = await signIn("held-body@example.com");
		const text = "Held open.";
		const parts = new TextEncoder().encode(
			JSON.stringify({ text, voice: "af_heart" }),
		);
		// Pulled only when the Worker reads, so the second pull means it is waiting on the body.
		let reading = () => {};
		const waiting = new Promise<void>((resolve) => {
			reading = resolve;
		});
		let finish = () => {};
		const finished = new Promise<void>((resolve) => {
			finish = resolve;
		});
		let pulls = 0;
		const body = new ReadableStream<Uint8Array>(
			{
				async pull(controller) {
					pulls++;
					if (pulls === 1) return controller.enqueue(parts.slice(0, 5));
					reading();
					await finished;
					controller.enqueue(parts.slice(5));
					controller.close();
				},
			},
			{ highWaterMark: 0 },
		);
		const slow = hold(text);
		const ctx = createExecutionContext();
		const response = worker.fetch(
			speakRequest(cookie, text, undefined, body) as Parameters<
				typeof worker.fetch
			>[0],
			{ ...env, EMAIL: fakeEmail } as unknown as Env,
			ctx,
		);
		await waiting;
		vi.mocked(clock.now).mockReturnValue(NOW + 31_000);
		finish();
		await slow.asked;
		const lease = await env.DB.prepare(
			"SELECT expires_at FROM voice_places WHERE account_id = ?1",
		)
			.bind(accountId)
			.first<{ expires_at: number }>();
		expect(lease?.expires_at).toBe(NOW + 31_000 + 30_000);
		slow.answer();
		await response;
		await waitOnExecutionContext(ctx);
	});

	it("removes the Account's places with the Account", async () => {
		const { cookie, accountId } = await signIn("erased@example.com");
		const kept = hold("Kept.");
		const a = start(cookie, "Kept.");
		await kept.asked;
		expect(await placesHeld(accountId)).toBe(1);
		await env.DB.prepare("DELETE FROM auth_accounts WHERE id = ?1")
			.bind(accountId)
			.run();
		expect(await placesHeld(accountId)).toBe(0);
		kept.answer();
		await a.done();
	});
});
