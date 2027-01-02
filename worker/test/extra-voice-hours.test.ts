// Seam: the Worker over HTTP, with its real database (ticket 102). The owner gives one Account
// extra Voice Hours with the SQL command in docs/OWNER.md; this file runs that same command.
import { env } from "cloudflare:workers";
import { MAX_EXTRA_VOICE_HOURS, TURNSTILE_ACTION } from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clock } from "../src/auth";
import { applyBillingEvent } from "../src/billing/entitlement";
import { runDailyLifecycle } from "../src/lifecycle";
import { network } from "./network";
import { acceptAll, POSTHOG_CAPTURE_URL } from "./posthog-capture";
import { call, mail, NOW, PERIOD_END, signIn } from "./voice-sign-in";

const MODAL = "https://modal.test/speak";
const HOUR = 3600;

/** The owner's command from docs/OWNER.md, with the Account ID and the hours filled in. */
async function giveExtraHours(accountId: string, hours: number | string) {
	return env.DB.prepare(
		"UPDATE auth_accounts SET extra_voice_hours = ?2 WHERE id = ?1 RETURNING email, extra_voice_hours",
	)
		.bind(accountId, hours)
		.all();
}

async function usage(cookie: string) {
	const res = await call("/api/voice/usage", { cookie });
	expect(res.status).toBe(200);
	return (await res.json()) as { usedSeconds: number; limitSeconds: number };
}

async function planHours(cookie: string): Promise<number> {
	const res = await call("/api/plan", { cookie });
	expect(res.status).toBe(200);
	const body = (await res.json()) as { limits: { voiceHoursPerMonth: number } };
	return body.limits.voiceHoursPerMonth;
}

/** Sets this month's Voice Hours used, as if the reader had listened that long. */
async function useUp(
	account: { cookie: string; accountId: string },
	seconds: number,
) {
	const { periodKey } = (await (
		await call("/api/voice/usage", { cookie: account.cookie })
	).json()) as { periodKey: string };
	await env.DB.prepare(
		`INSERT INTO voice_usage (account_id, period_key, used_seconds) VALUES (?1, ?2, ?3)
		 ON CONFLICT (account_id, period_key) DO UPDATE SET used_seconds = ?3, in_flight = 0`,
	)
		.bind(account.accountId, periodKey, seconds)
		.run();
}

function speak(cookie: string) {
	return call("/api/voice/speak", {
		method: "POST",
		cookie,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ text: "Hello.", voice: "af_heart" }),
	});
}

beforeEach(async () => {
	mail.length = 0;
	vi.spyOn(clock, "now").mockReturnValue(NOW);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM auth_accounts"),
		env.DB.prepare("DELETE FROM voice_global_budget"),
	]);
	network.use(
		http.post(POSTHOG_CAPTURE_URL, acceptAll),
		http.post("https://challenges.cloudflare.com/turnstile/v0/siteverify", () =>
			HttpResponse.json({
				success: true,
				hostname: "speeedy.app",
				action: TURNSTILE_ACTION,
			}),
		),
		http.post(
			MODAL,
			() =>
				new HttpResponse(new Uint8Array([1]), {
					headers: { "content-type": "audio/mp4", "x-audio-seconds": "1" },
				}),
		),
	);
});
afterEach(() => vi.restoreAllMocks());

describe("extra Voice Hours for one Account (ticket 102)", () => {
	it("raise one Account's limit in the voice check, the usage answer and the plan answer, and leave every other Account's alone", async () => {
		const given = await signIn("given@example.com");
		const other = await signIn("other@example.com");
		const changed = await giveExtraHours(given.accountId, 10);
		expect(changed.results).toEqual([
			{ email: "given@example.com", extra_voice_hours: 10 },
		]);

		expect((await usage(given.cookie)).limitSeconds).toBe(30 * HOUR);
		expect((await usage(other.cookie)).limitSeconds).toBe(20 * HOUR);
		expect(await planHours(given.cookie)).toBe(30);
		expect(await planHours(other.cookie)).toBe(20);

		// Both have used their plan's 20 hours: only the Account given more may go on.
		await useUp(given, 20 * HOUR);
		await useUp(other, 20 * HOUR);
		expect((await speak(given.cookie)).status).toBe(200);
		const refused = await speak(other.cookie);
		expect(refused.status).toBe(429);
		expect(await refused.json()).toEqual({ error: "voice_hours_exhausted" });

		// And the extra hours run out too.
		await useUp(given, 30 * HOUR);
		const spent = await speak(given.cookie);
		expect(spent.status).toBe(429);
		expect(await spent.json()).toEqual({ error: "voice_hours_exhausted" });
	});

	it("give nothing to an Account without Plus", async () => {
		const never = await signIn("never-paid@example.com", false);
		const ended = await signIn("ended@example.com");
		await env.DB.prepare(
			"UPDATE billing_entitlements SET status = 'ended' WHERE account_id = ?1",
		)
			.bind(ended.accountId)
			.run();
		await giveExtraHours(never.accountId, 10);
		await giveExtraHours(ended.accountId, 10);

		for (const reader of [never, ended]) {
			expect((await usage(reader.cookie)).limitSeconds).toBe(0);
			expect(await planHours(reader.cookie)).toBe(0);
			const res = await speak(reader.cookie);
			expect(res.status).toBe(403);
			expect(await res.json()).toEqual({ error: "plus_required" });
		}
	});

	it("survive billing events: Plus ending hides them, and Plus coming back brings them back", async () => {
		const reader = await signIn("renews@example.com");
		await giveExtraHours(reader.accountId, 10);
		const state = {
			plan: "plus" as const,
			periodEnd: PERIOD_END,
			cancelAtPeriodEnd: false,
			subscriptionId: "sub_1",
			paying: true,
			unplaced: [],
			customerEmail: "renews@example.com",
		};
		await applyBillingEvent(env, "polar", {
			kind: "ended",
			accountId: reader.accountId,
			state: { ...state, status: "ended", periodEnd: null },
			asOf: NOW + 1,
		});
		expect(await planHours(reader.cookie)).toBe(0);

		await applyBillingEvent(env, "polar", {
			kind: "started",
			accountId: reader.accountId,
			state: { ...state, status: "active" },
			asOf: NOW + 2,
		});
		expect(await planHours(reader.cookie)).toBe(30);
		expect((await usage(reader.cookie)).limitSeconds).toBe(30 * HOUR);
	});

	it("accept fractional hours through the maximum and reject invalid grants", async () => {
		const reader = await signIn("bounds@example.com");
		for (const hours of [2.5, MAX_EXTRA_VOICE_HOURS]) {
			await giveExtraHours(reader.accountId, hours);
			expect(await planHours(reader.cookie)).toBe(20 + hours);
		}
		for (const invalid of [-5, MAX_EXTRA_VOICE_HOURS + 0.01, "ten"]) {
			await expect(giveExtraHours(reader.accountId, invalid)).rejects.toThrow(
				/CHECK constraint failed/,
			);
		}
	});

	it("are in Download my data", async () => {
		const reader = await signIn("export@example.com");
		await giveExtraHours(reader.accountId, 10);
		const res = await call("/api/account/export", { cookie: reader.cookie });
		expect(res.status).toBe(200);
		const raw = JSON.parse(await res.text()) as {
			account: { extraVoiceHours: unknown };
		};
		expect(raw.account.extraVoiceHours).toBe(10);
	});

	it("go when the Account is deleted: the same email signing up again starts with none", async () => {
		const first = await signIn("deleted@example.com");
		await giveExtraHours(first.accountId, 10);
		network.use(
			http.delete(
				"https://polar.test/v1/customers/external/:id",
				() => new HttpResponse(null, { status: 204 }),
			),
		);
		const deleted = await call("/api/account/delete", {
			method: "POST",
			cookie: first.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ confirm: true }),
		});
		expect(deleted.status).toBe(200);

		const again = await signIn("deleted@example.com");
		expect(again.accountId).not.toBe(first.accountId);
		expect(await planHours(again.cookie)).toBe(20);
		expect((await usage(again.cookie)).limitSeconds).toBe(20 * HOUR);
	});

	it("are cleared 30 days after Plus ends, even though the free Account stays (ticket 158)", async () => {
		const DAY_MS = 24 * 60 * 60 * 1000;
		const reader = await signIn("ended-cleared@example.com");
		await giveExtraHours(reader.accountId, 10);
		await env.DB.prepare(
			"UPDATE billing_entitlements SET status = 'ended', ended_at = ?2 WHERE account_id = ?1",
		)
			.bind(reader.accountId, NOW)
			.run();
		network.use(
			http.get("https://polar.test/v1/customers/external/:id/state", () =>
				HttpResponse.json({ active_subscriptions: [] }),
			),
			http.delete(
				"https://polar.test/v1/customers/external/:id",
				() => new HttpResponse(null, { status: 204 }),
			),
		);
		await runDailyLifecycle(
			{
				...env,
				EMAIL: { send: async () => ({ messageId: "m1" }) },
			} as unknown as Env,
			NOW + 30 * DAY_MS,
		);
		// Account and Sign-in stay, but extra hours are cleared and do not return on resubscribe.
		await applyBillingEvent(env, "polar", {
			kind: "started",
			accountId: reader.accountId,
			state: {
				plan: "plus",
				status: "active",
				periodEnd: NOW + 60 * DAY_MS,
				cancelAtPeriodEnd: false,
				subscriptionId: "sub_2",
				paying: true,
				unplaced: [],
				customerEmail: "ended-cleared@example.com",
			},
			asOf: NOW + 35 * DAY_MS,
		});
		vi.spyOn(clock, "now").mockReturnValue(NOW + 35 * DAY_MS);
		expect(await planHours(reader.cookie)).toBe(20);
		expect((await usage(reader.cookie)).limitSeconds).toBe(20 * HOUR);
	});

	it("are never granted by Worker code: only cleared to 0 when ended Plus data is purged", () => {
		const sources = import.meta.glob("../src/**/*.ts", {
			query: "?raw",
			import: "default",
			eager: true,
		});
		expect(Object.keys(sources).length).toBeGreaterThan(10);
		const writers = Object.entries(sources)
			.filter(([, text]) =>
				/\b(?:UPDATE|INSERT|REPLACE)\b[^`]*\bextra_voice_hours\b/i.test(text),
			)
			.map(([path]) => path);
		expect(writers).toEqual(["../src/lifecycle.ts"]);
		const nonZeroWriters = Object.entries(sources)
			.filter(([, text]) =>
				/\b(?:UPDATE|INSERT|REPLACE)\b[^`]*\bextra_voice_hours\b(?!\s*=\s*0\b)/i.test(
					text,
				),
			)
			.map(([path]) => path);
		expect(nonZeroWriters).toEqual([]);
	});
});
