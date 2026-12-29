// Seam: the Worker over HTTP, with its real database (ticket 102). The owner gives one Account
// extra Voice Hours with the SQL command in docs/OWNER.md; this file runs that same command.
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
import { applyBillingEvent } from "../src/billing/entitlement";
import { network } from "./network";
import { acceptAll, POSTHOG_CAPTURE_URL } from "./posthog-capture";

const SITE = "https://speeedy.app";
const MODAL = "https://modal.test/speak";
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const PERIOD_END = Date.UTC(2027, 0, 9, 12, 0, 0);
const HOUR = 3600;

let mail: { subject?: string }[];
let ipCounter = 0;

const fakeEmail = {
	async send(message: { subject?: string }) {
		mail.push(message);
		return { messageId: `m${mail.length}` };
	},
};

async function call(
	path: string,
	init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
	const { cookie, ...rest } = init;
	const headers = new Headers(rest.headers);
	if (rest.method && rest.method !== "GET" && !headers.has("origin")) {
		headers.set("origin", SITE);
		headers.set("sec-fetch-site", "same-origin");
	}
	if (cookie) headers.set("cookie", cookie);
	ipCounter += 1;
	headers.set("cf-connecting-ip", `198.51.100.${(ipCounter % 250) + 1}`);
	const ctx = createExecutionContext();
	const res = await worker.fetch(
		new Request(`${SITE}${path}`, { ...rest, headers }) as Parameters<
			typeof worker.fetch
		>[0],
		{ ...env, EMAIL: fakeEmail } as unknown as Env,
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

/** The owner's command from docs/OWNER.md, with the reader's email and the hours filled in. */
async function giveExtraHours(email: string, hours: number) {
	return env.DB.prepare(
		"UPDATE auth_accounts SET extra_voice_hours = ?2 WHERE email = ?1",
	)
		.bind(email, hours)
		.run();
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
	mail = [];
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
		const changed = await giveExtraHours("given@example.com", 10);
		expect(changed.meta.changes).toBe(1);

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
		await giveExtraHours("never-paid@example.com", 10);
		await giveExtraHours("ended@example.com", 10);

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
		await giveExtraHours("renews@example.com", 10);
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

	it("can never be negative", async () => {
		const reader = await signIn("negative@example.com");
		await expect(giveExtraHours("negative@example.com", -5)).rejects.toThrow(
			/CHECK constraint failed/,
		);
		expect(await planHours(reader.cookie)).toBe(20);
	});

	it("are in Download my data", async () => {
		const reader = await signIn("export@example.com");
		await giveExtraHours("export@example.com", 10);
		const res = await call("/api/account/export", { cookie: reader.cookie });
		expect(res.status).toBe(200);
		const raw = JSON.parse(await res.text()) as {
			account: { extraVoiceHours: unknown };
		};
		expect(raw.account.extraVoiceHours).toBe(10);
	});

	it("go when the Account is deleted: the same email signing up again starts with none", async () => {
		const first = await signIn("deleted@example.com");
		await giveExtraHours("deleted@example.com", 10);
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

	it("are written by no Worker code: only the owner's command sets them", () => {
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
		expect(writers).toEqual([]);
	});
});
