import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { TURNSTILE_ACTION } from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { clock, requireSession } from "../src/auth";
import { network } from "./network";
import { acceptAll, POSTHOG_CAPTURE_URL, readCapture } from "./posthog-capture";

const SITE = "https://speeedy.app";
const MODAL = "https://modal.test/speak";
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const PERIOD_END = Date.UTC(2027, 0, 9, 12, 0, 0);

interface Mail {
	to: string;
	subject: string;
	text?: string;
}
let mail: Mail[];
let events: { event: string; properties: Record<string, unknown> }[];
let ipCounter = 0;

const fakeEmail = {
	async send(message: Mail) {
		mail.push(message);
		return { messageId: `m${mail.length}` };
	},
};

async function call(
	path: string,
	init: RequestInit & {
		cookie?: string;
		bindings?: Record<string, unknown>;
	} = {},
) {
	const { cookie, bindings, ...rest } = init;
	const headers = new Headers(rest.headers);
	if (rest.method && rest.method !== "GET" && !headers.has("origin")) {
		headers.set("origin", SITE);
		headers.set("sec-fetch-site", "same-origin");
	}
	if (cookie) headers.set("cookie", cookie);
	if (!headers.has("cf-connecting-ip")) {
		ipCounter += 1;
		headers.set("cf-connecting-ip", `198.51.100.${(ipCounter % 250) + 1}`);
	}
	const ctx = createExecutionContext();
	const res = await worker.fetch(
		new Request(`${SITE}${path}`, { ...rest, headers }) as Parameters<
			typeof worker.fetch
		>[0],
		{ ...env, EMAIL: fakeEmail, ...bindings } as unknown as Env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return res;
}

async function signIn(email: string, withPlus = true) {
	await call("/api/auth/code", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, turnstile: "ok" }),
	});
	const code = mail.at(-1)?.subject?.match(/\d{6}/)?.[0] ?? "";
	const res = await call("/api/auth/verify", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, code, surface: "web" }),
	});
	const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
	const session = await requireSession(
		new Request(`${SITE}/api/plan`, { headers: { cookie } }),
	);
	if (!session) throw new Error("sign-in failed");
	if (withPlus) {
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, period_end, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?3, ?3)`,
		)
			.bind(session.account.id, PERIOD_END, NOW)
			.run();
	}
	return { cookie, accountId: session.account.id };
}

async function setPeriodEnd(accountId: string, end: number | null) {
	await env.DB.prepare(
		"UPDATE billing_entitlements SET period_end = ?2 WHERE account_id = ?1",
	)
		.bind(accountId, end)
		.run();
}

async function voiceUsage(cookie: string) {
	const res = await call("/api/voice/usage", { cookie });
	expect(res.status).toBe(200);
	return res.json();
}

beforeEach(async () => {
	mail = [];
	events = [];
	vi.spyOn(clock, "now").mockReturnValue(NOW);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM auth_accounts"),
		env.DB.prepare("DELETE FROM voice_global_budget"),
	]);
	network.use(
		http.post(POSTHOG_CAPTURE_URL, async ({ request }) => {
			events.push(...((await readCapture(request)).batch as typeof events));
			return acceptAll();
		}),
		http.post("https://challenges.cloudflare.com/turnstile/v0/siteverify", () =>
			HttpResponse.json({
				success: true,
				hostname: "speeedy.app",
				action: TURNSTILE_ACTION,
			}),
		),
	);
});
afterEach(() => vi.restoreAllMocks());

describe("Worker voice module: /api/voice/* (ticket 58)", () => {
	it("lets a yearly Plus reader use a Server Voice again the instant the next month starts", async () => {
		const { cookie, accountId } = await signIn("yearly@example.com");
		await setPeriodEnd(accountId, Date.UTC(2027, 10, 10, 12));
		network.use(
			http.post(
				MODAL,
				() =>
					new HttpResponse(new Uint8Array([1]), {
						headers: { "x-audio-seconds": "3" },
					}),
			),
		);
		const speak = () =>
			call("/api/voice/speak", {
				method: "POST",
				cookie,
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ text: "Hello.", voice: "af_heart" }),
			});
		expect((await speak()).status).toBe(200);
		await env.DB.prepare(
			"UPDATE voice_usage SET used_seconds = ?2 WHERE account_id = ?1",
		)
			.bind(accountId, 20 * 3600)
			.run();

		const reset = Date.UTC(2026, 11, 10, 12);
		vi.mocked(clock.now).mockReturnValue(reset - 1);
		const exhausted = await speak();
		expect(exhausted.status).toBe(429);
		expect(await exhausted.json()).toEqual({ error: "voice_hours_exhausted" });
		vi.mocked(clock.now).mockReturnValue(reset);
		expect((await speak()).status).toBe(200);
		expect(await voiceUsage(cookie)).toEqual({
			periodKey: `sub:${Date.UTC(2027, 0, 10, 12)}`,
			usedSeconds: 3,
			limitSeconds: 20 * 3600,
		});
	});

	it("keeps the existing monthly count through grace and resets only on renewal", async () => {
		const { cookie, accountId } = await signIn("monthly@example.com");
		await env.DB.prepare(
			"INSERT INTO voice_usage (account_id, period_key, used_seconds) VALUES (?1, ?2, 72000)",
		)
			.bind(accountId, `sub:${PERIOD_END}`)
			.run();
		for (const now of [NOW, PERIOD_END, PERIOD_END + 3 * 86_400_000 - 1]) {
			vi.mocked(clock.now).mockReturnValue(now);
			expect(await voiceUsage(cookie)).toEqual({
				periodKey: `sub:${PERIOD_END}`,
				usedSeconds: 72000,
				limitSeconds: 72000,
			});
		}

		const renewedEnd = Date.UTC(2027, 1, 9, 12);
		await setPeriodEnd(accountId, renewedEnd);
		expect(await voiceUsage(cookie)).toEqual({
			periodKey: `sub:${renewedEnd}`,
			usedSeconds: 0,
			limitSeconds: 72000,
		});
	});

	it("falls back to the UTC calendar month without a period end", async () => {
		const { cookie, accountId } = await signIn("calendar@example.com");
		await setPeriodEnd(accountId, null);
		expect(await voiceUsage(cookie)).toMatchObject({
			periodKey: "cal:2026-12",
		});
		vi.mocked(clock.now).mockReturnValue(Date.UTC(2027, 0, 1));
		expect(await voiceUsage(cookie)).toMatchObject({
			periodKey: "cal:2027-01",
		});
	});

	it("requires session and active Plus entitlement", async () => {
		expect(
			(
				await call("/api/voice/speak", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ text: "Hi.", voice: "af_heart" }),
				})
			).status,
		).toBe(401);

		const free = await signIn("free@example.com", false);
		expect(
			(
				await call("/api/voice/speak", {
					method: "POST",
					cookie: free.cookie,
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ text: "Hi.", voice: "af_heart" }),
				})
			).status,
		).toBe(403);
	});

	it("validates text length (<=500), voice, and speed", async () => {
		const { cookie } = await signIn("validate@example.com");
		const post = (body: unknown) =>
			call("/api/voice/speak", {
				method: "POST",
				cookie,
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		expect(
			(await post({ text: "a".repeat(501), voice: "af_heart" })).status,
		).toBe(400);
		expect(
			(await post({ text: "Hi.", voice: "af_heart", speed: 2.5 })).status,
		).toBe(400);
		expect((await post({ text: "Hi.", voice: "../evil" })).status).toBe(400);
	});

	it("reserves, calls Modal with proxy-auth, streams audio, settles to X-Audio-Seconds, and exposes /api/voice/usage", async () => {
		const { cookie } = await signIn("reader@example.com");
		const modalCalls: {
			key: string | null;
			secret: string | null;
			body: unknown;
		}[] = [];
		network.use(
			http.post(MODAL, async ({ request }) => {
				modalCalls.push({
					key: request.headers.get("modal-key"),
					secret: request.headers.get("modal-secret"),
					body: await request.json(),
				});
				return new HttpResponse(new Uint8Array([1, 2, 3, 4]), {
					status: 200,
					headers: {
						"content-type": "audio/mp4",
						"x-audio-seconds": "3.5",
						"x-word-timings": "[[0,0,1.2]]",
					},
				});
			}),
		);

		const res = await call("/api/voice/speak", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				text: "Hello there, reader.",
				voice: "af_heart",
				speed: 1,
			}),
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("audio/mp4");
		expect(res.headers.get("x-word-timings")).toBe("[[0,0,1.2]]");
		expect(res.headers.get("x-audio-seconds")).toBe("3.5");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(
			new Uint8Array([1, 2, 3, 4]),
		);
		expect(modalCalls[0]).toEqual({
			key: "modal_test_key",
			secret: "modal_test_secret",
			body: { text: "Hello there, reader.", voice: "af_heart", speed: 1 },
		});

		const usageRes = await call("/api/voice/usage", { cookie });
		expect(usageRes.status).toBe(200);
		expect(await usageRes.json()).toEqual({
			usedSeconds: 3.5,
			limitSeconds: 20 * 3600,
			periodKey: `sub:${PERIOD_END}`,
		});
		expect(
			events.some(
				(e) => e.event === "voice_request" && e.properties.outcome === "ok",
			),
		).toBe(true);
	});

	it("releases reservation on Modal failure and enforces in-flight, 5-min rate, and monthly quota limits", async () => {
		const { cookie, accountId } = await signIn("limits@example.com");
		network.use(
			http.post(MODAL, () =>
				HttpResponse.json({ error: "synthesis-failed" }, { status: 500 }),
			),
		);
		const failed = await call("/api/voice/speak", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "Hello.", voice: "af_heart" }),
		});
		expect(failed.status).toBe(502);
		const afterFail = await env.DB.prepare(
			"SELECT used_seconds, in_flight FROM voice_usage WHERE account_id = ?1",
		)
			.bind(accountId)
			.first<{ used_seconds: number; in_flight: number }>();
		expect(afterFail).toEqual({ used_seconds: 0, in_flight: 0 });

		// 2 in flight (with live lease) blocks a 3rd, while a stale lease recovers automatically.
		await env.DB.prepare(
			"UPDATE voice_usage SET in_flight = 2, in_flight_expires_at = ?2 WHERE account_id = ?1",
		)
			.bind(accountId, NOW + 30_000)
			.run();
		const inFlightRes = await call("/api/voice/speak", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "Hello.", voice: "af_heart" }),
		});
		expect(inFlightRes.status).toBe(429);
		expect(await inFlightRes.json()).toEqual({ error: "too_many_in_flight" });
		expect(events.at(-1)?.properties.outcome).toBe("too_many_in_flight");

		// Expired lease (crashed isolate) does not permanently lock out the Account.
		network.use(
			http.post(
				MODAL,
				() =>
					new HttpResponse(new Uint8Array([9]), {
						status: 200,
						headers: { "content-type": "audio/mp4", "x-audio-seconds": "1" },
					}),
			),
		);
		await env.DB.prepare(
			"UPDATE voice_usage SET in_flight_expires_at = ?2 WHERE account_id = ?1",
		)
			.bind(accountId, NOW - 1000)
			.run();
		expect(
			(
				await call("/api/voice/speak", {
					method: "POST",
					cookie,
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ text: "Recovered.", voice: "af_heart" }),
				})
			).status,
		).toBe(200);

		// Exhausted 20h monthly cap returns voice_hours_exhausted.
		await env.DB.prepare(
			"UPDATE voice_usage SET in_flight = 0, used_seconds = ?2 WHERE account_id = ?1",
		)
			.bind(accountId, 20 * 3600)
			.run();
		const exhausted = await call("/api/voice/speak", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "Hello.", voice: "af_heart" }),
		});
		expect(exhausted.status).toBe(429);
		expect(await exhausted.json()).toEqual({ error: "voice_hours_exhausted" });
	});

	it("frees the in-flight slot even when the reader leaves before Modal answers", async () => {
		const { cookie, accountId } = await signIn("left@example.com");
		let answer = () => {};
		const asked = new Promise<void>((resolve) => {
			network.use(
				http.post(MODAL, async () => {
					resolve();
					await new Promise<void>((done) => {
						answer = done;
					});
					return new HttpResponse(new Uint8Array([9]), {
						status: 200,
						headers: { "content-type": "audio/mp4", "x-audio-seconds": "1" },
					});
				}),
			);
		});
		const ctx = createExecutionContext();
		const waitUntil = vi.spyOn(ctx, "waitUntil");
		void worker.fetch(
			new Request(`${SITE}/api/voice/speak`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: SITE,
					cookie,
				},
				body: JSON.stringify({ text: "Hello.", voice: "af_heart" }),
			}) as Parameters<typeof worker.fetch>[0],
			{ ...env, EMAIL: fakeEmail } as unknown as Env,
			ctx,
		);
		await asked;
		// Cloudflare may stop a request whose reader has gone, except for what waitUntil holds.
		expect(waitUntil).toHaveBeenCalled();
		answer();
		await waitOnExecutionContext(ctx);
		expect(
			await env.DB.prepare(
				"SELECT used_seconds, in_flight FROM voice_usage WHERE account_id = ?1",
			)
				.bind(accountId)
				.first(),
		).toEqual({ used_seconds: 1, in_flight: 0 });
	});

	it("warm-up pings Modal and counts toward global budget only, not the Account's Voice Hours", async () => {
		const { cookie } = await signIn("warm@example.com");
		const bodies: unknown[] = [];
		network.use(
			http.post(MODAL, async ({ request }) => {
				bodies.push(await request.json());
				return new HttpResponse(null, { status: 204 });
			}),
		);
		const res = await call("/api/voice/warm", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(res.status).toBe(204);
		// Second warm within 60 s short-circuits without calling Modal or charging global budget.
		const second = await call("/api/voice/warm", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(second.status).toBe(204);
		expect(bodies).toEqual([{ warm: true }]);

		const usageRes = await call("/api/voice/usage", { cookie });
		expect(
			((await usageRes.json()) as { usedSeconds: number }).usedSeconds,
		).toBe(0);
		const globalRow = await env.DB.prepare(
			"SELECT used_seconds FROM voice_global_budget WHERE month = '2026-12'",
		).first<{ used_seconds: number }>();
		expect(globalRow?.used_seconds).toBe(1);
	});

	it("emails author at 50% and 80% of global budget and pauses at 100%", async () => {
		const { cookie } = await signIn("budget@example.com");
		mail = [];
		network.use(
			http.post(
				MODAL,
				() =>
					new HttpResponse(new Uint8Array([1]), {
						status: 200,
						headers: {
							"content-type": "audio/mp4",
							"x-audio-seconds": "10",
						},
					}),
			),
		);
		// Use a tiny 100s global budget (~0.0278h) to exercise 50%, 80%, and 100% cleanly.
		const smallBudget = { VOICE_GLOBAL_BUDGET_HOURS: String(100 / 3600) };

		await env.DB.prepare(
			"INSERT INTO voice_global_budget (month, used_seconds) VALUES ('2026-12', 45)",
		).run();
		expect(
			(
				await call("/api/voice/speak", {
					method: "POST",
					cookie,
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ text: "Fifty.", voice: "af_heart" }),
					bindings: smallBudget,
				})
			).status,
		).toBe(200);
		expect(mail.map((m) => m.subject)).toEqual([
			"Speeedy Server Voices global budget reached 50% (2026-12)",
		]);

		await env.DB.prepare(
			"UPDATE voice_global_budget SET used_seconds = 75 WHERE month = '2026-12'",
		).run();
		expect(
			(
				await call("/api/voice/speak", {
					method: "POST",
					cookie,
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ text: "Eighty.", voice: "af_heart" }),
					bindings: smallBudget,
				})
			).status,
		).toBe(200);
		expect(mail.map((m) => m.subject)).toEqual([
			"Speeedy Server Voices global budget reached 50% (2026-12)",
			"Speeedy Server Voices global budget reached 80% (2026-12)",
		]);

		await env.DB.prepare(
			"UPDATE voice_global_budget SET used_seconds = 100 WHERE month = '2026-12'",
		).run();
		const paused = await call("/api/voice/speak", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "Full.", voice: "af_heart" }),
			bindings: smallBudget,
		});
		expect(paused.status).toBe(503);
		expect(await paused.json()).toEqual({ error: "voice_budget_paused" });
		expect(mail.at(-1)?.subject).toContain("100%");
	});
});
