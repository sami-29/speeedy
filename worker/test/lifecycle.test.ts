import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { type AccountEnv, accountR2Prefix } from "../src/account";
import {
	applyBillingEvent,
	hasPaid,
	recordCheckout,
} from "../src/billing/entitlement";
import {
	DAILY_CRON,
	runDailyLifecycle,
	STALE_ANNOUNCEMENT_MS,
} from "../src/lifecycle";
import { documentR2Key } from "../src/sync";
import { network } from "./network";

const POLAR = "https://polar.test/v1";
const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_NOW = Date.UTC(2026, 11, 9, 3, 0, 0);

interface Mail {
	to: string;
	subject: string;
	text?: string;
}
let mail: Mail[];
const fakeEmail = {
	async send(message: Mail) {
		mail.push(message);
		return { messageId: `m${mail.length}` };
	},
};

function makeFakeBucket(initial: Record<string, string> = {}) {
	const store = new Map(Object.entries(initial));
	return {
		store,
		async list(opts: { prefix?: string; cursor?: string; limit?: number }) {
			const prefix = opts.prefix ?? "";
			const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
			const start = opts.cursor ? Number(opts.cursor) : 0;
			const limit = opts.limit ?? 1000;
			const slice = keys.slice(start, start + limit);
			const next = start + slice.length;
			return {
				objects: slice.map((key) => ({ key })),
				truncated: next < keys.length,
				cursor: next < keys.length ? String(next) : undefined,
			};
		},
		async delete(keys: string | string[]) {
			for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
		},
	};
}

async function seedAccount(
	id: string,
	email: string,
	createdAt: number,
): Promise<void> {
	await env.DB.prepare(
		"INSERT INTO auth_accounts (id, email, created_at) VALUES (?1, ?2, ?3)",
	)
		.bind(id, email, createdAt)
		.run();
}

beforeEach(async () => {
	mail = [];
	await env.DB.batch([
		env.DB.prepare("DELETE FROM auth_accounts"),
		env.DB.prepare("DELETE FROM pending_r2_erasures"),
	]);
});
afterEach(() => vi.restoreAllMocks());

async function endedAccount(id: string) {
	const created = BASE_NOW - 60 * DAY_MS;
	await seedAccount(id, `${id}@example.com`, created);
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, first_active_at, as_of, ended_at)
			 VALUES (?1, 'plus', 'ended', 'polar', ?2, ?3, ?3)`,
		).bind(id, created, BASE_NOW),
		env.DB.prepare(
			"INSERT INTO auth_sessions (id, account_id, created_at, last_used_at, surface) VALUES (?1, ?1, ?2, ?3, 'web')",
		).bind(id, created, BASE_NOW),
		env.DB.prepare(
			"INSERT INTO sync_accounts (account_id, generation) VALUES (?1, 'original')",
		).bind(id),
		env.DB.prepare(
			"INSERT INTO sync_consent (account_id, consent, changed_at) VALUES (?1, 'on', ?2)",
		).bind(id, created),
		env.DB.prepare(
			"INSERT INTO sync_settings (account_id, key, value_json, changed_at, seq) VALUES (?1, 'theme', '1', ?2, 1)",
		).bind(id, created),
	]);
	return documentR2Key(id, "original", "doc");
}

const rowFor = (table: string, accountId: string) =>
	env.DB.prepare(`SELECT 1 FROM ${table} WHERE account_id = ?1`)
		.bind(accountId)
		.first();

describe("Plus lifecycle daily Cron and emails (ticket 51)", () => {
	it("deletes unpaid Accounts silently after 7 days through the daily Cron", async () => {
		await seedAccount(
			"acc_unpaid_old",
			"old@example.com",
			BASE_NOW - 8 * DAY_MS,
		);
		await seedAccount(
			"acc_unpaid_new",
			"new@example.com",
			BASE_NOW - 2 * DAY_MS,
		);

		const controller = createScheduledController({
			cron: DAILY_CRON,
			scheduledTime: BASE_NOW,
		});
		await worker.scheduled(controller, {
			...env,
			EMAIL: fakeEmail,
		} as unknown as Env);

		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind("acc_unpaid_old")
				.first(),
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind("acc_unpaid_new")
				.first(),
		).not.toBeNull();
		expect(mail).toEqual([]);
	});

	it("warns twice and erases only the Plus data at 30 days, keeping the Account and Sign-ins", async () => {
		const id = "acc_ended_1";
		const key = await endedAccount(id);
		await recordCheckout(env, id, "polar", BASE_NOW - 60 * DAY_MS);
		await env.DB.batch([
			env.DB.prepare(
				"UPDATE auth_accounts SET extra_voice_hours = 10 WHERE id = ?1",
			).bind(id),
			env.DB.prepare(
				"INSERT INTO voice_usage (account_id, period_key) VALUES (?1, 'cal:2026-12')",
			).bind(id),
			env.DB.prepare(
				"INSERT INTO billing_email_syncs VALUES (?1, 'polar', ?2)",
			).bind(id, BASE_NOW),
		]);

		const erasedAtPolar: string[] = [];
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				erasedAtPolar.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);
		const bucket = makeFakeBucket({
			[key]: '{"text":"hi"}',
			"sync/other/keep.json": "{}",
		});
		const testEnv = {
			...env,
			EMAIL: fakeEmail,
			SYNC_BUCKET: bucket,
		} as unknown as AccountEnv;

		// Day 0: sends ended email once.
		await runDailyLifecycle(testEnv, BASE_NOW);
		expect(mail.map((m) => m.subject)).toEqual([
			"Your Speeedy Plus subscription has ended",
		]);

		// Day 5: no duplicate email.
		await runDailyLifecycle(testEnv, BASE_NOW + 5 * DAY_MS);
		expect(mail).toHaveLength(1);

		// Day 23 (7 days before deletion): sends final warning once.
		await runDailyLifecycle(testEnv, BASE_NOW + 23 * DAY_MS);
		expect(mail.map((m) => m.subject)).toEqual([
			"Your Speeedy Plus subscription has ended",
			"Your Speeedy server copy will be deleted in 7 days",
		]);

		await runDailyLifecycle(testEnv, BASE_NOW + 30 * DAY_MS - 1);
		expect(mail).toHaveLength(2);
		expect(erasedAtPolar).toEqual([]);
		expect(await rowFor("sync_settings", id)).not.toBeNull();
		expect(bucket.store.has(key)).toBe(true);

		await runDailyLifecycle(testEnv, BASE_NOW + 30 * DAY_MS);
		await runDailyLifecycle(testEnv, BASE_NOW + 31 * DAY_MS);
		expect(erasedAtPolar).toEqual([id]);
		expect(await rowFor("auth_sessions", id)).not.toBeNull();
		expect(
			await env.DB.prepare(
				"SELECT extra_voice_hours FROM auth_accounts WHERE id = ?1",
			)
				.bind(id)
				.first("extra_voice_hours"),
		).toBe(0);
		for (const table of [
			"billing_customers",
			"billing_entitlements",
			"billing_email_syncs",
			"sync_accounts",
			"sync_consent",
			"sync_settings",
			"voice_usage",
		])
			expect(await rowFor(table, id), table).toBeNull();
		expect([...bucket.store.keys()]).toEqual(["sync/other/keep.json"]);
		expect(await hasPaid(env, id)).toBe(true);
		for (const message of mail) {
			expect(message.text).toContain("free Account");
			expect(message.text).toContain("synced");
			expect(message.text).toContain("billing");
		}
		const account = () =>
			env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(id)
				.first();
		await runDailyLifecycle(testEnv, BASE_NOW + 365 * DAY_MS - 1);
		expect(await account()).not.toBeNull();
		await runDailyLifecycle(testEnv, BASE_NOW + 365 * DAY_MS);
		expect(await account()).toBeNull();
	});

	it("keeps the Account and server copy when the reader resubscribes within 30 days", async () => {
		const id = "acc_resub";
		await seedAccount(id, "resub@example.com", BASE_NOW - 60 * DAY_MS);
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, first_active_at, as_of, ended_at)
			 VALUES (?1, 'plus', 'ended', 'polar', ?2, ?3, ?3)`,
		)
			.bind(id, BASE_NOW - 60 * DAY_MS, BASE_NOW)
			.run();

		const testEnv = { ...env, EMAIL: fakeEmail } as unknown as AccountEnv;
		await runDailyLifecycle(testEnv, BASE_NOW);
		expect(mail).toHaveLength(1);

		// Resubscribe on Day 20: clears ended_at and notification timestamps.
		await applyBillingEvent(env, "polar", {
			kind: "started",
			accountId: id,
			asOf: BASE_NOW + 20 * DAY_MS,
			state: {
				plan: "plus",
				status: "active",
				periodEnd: BASE_NOW + 385 * DAY_MS,
				cancelAtPeriodEnd: false,
				subscriptionId: "sub_new",
				paying: true,
				unplaced: [],
				customerEmail: "resub@example.com",
			},
		});

		// Day 35: Account is still alive and untouched.
		await runDailyLifecycle(testEnv, BASE_NOW + 35 * DAY_MS);
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(id)
				.first(),
		).not.toBeNull();
		expect(mail).toHaveLength(1);
	});

	it("finishes leftover R2 prefixes from pending_r2_erasures and clears stale sync announcements", async () => {
		const prefix = accountR2Prefix("acc_leftover");
		await env.DB.prepare(
			"INSERT INTO pending_r2_erasures (prefix, created_at) VALUES (?1, ?2)",
		)
			.bind(prefix, BASE_NOW - DAY_MS)
			.run();
		const bucket = makeFakeBucket({
			[`${prefix}doc_old.json`]: "{}",
			"sync/other/keep.json": "{}",
		});
		const cutoffs: number[] = [];

		await runDailyLifecycle(
			{
				...env,
				EMAIL: fakeEmail,
				SYNC_BUCKET: bucket,
			} as unknown as AccountEnv,
			BASE_NOW,
			{
				async clearStaleAnnouncements(_env, cutoffMs) {
					cutoffs.push(cutoffMs);
					return 3;
				},
			},
		);

		expect([...bucket.store.keys()]).toEqual(["sync/other/keep.json"]);
		expect(
			await env.DB.prepare(
				"SELECT 1 FROM pending_r2_erasures WHERE prefix = ?1",
			)
				.bind(prefix)
				.first(),
		).toBeNull();
		expect(cutoffs).toEqual([BASE_NOW - STALE_ANNOUNCEMENT_MS]);
	});

	it("clears Server Voice places whose request never settled (ticket 121)", async () => {
		await seedAccount("acc_voice", "voice@example.com", BASE_NOW - DAY_MS);
		await env.DB.batch(
			[
				["leaked", BASE_NOW - 1],
				["running", BASE_NOW + 20_000],
			].map(([id, expiresAt]) =>
				env.DB.prepare(
					"INSERT INTO voice_places (id, account_id, expires_at) VALUES (?1, 'acc_voice', ?2)",
				).bind(id, expiresAt),
			),
		);
		await runDailyLifecycle(
			{ ...env, EMAIL: fakeEmail } as unknown as AccountEnv,
			BASE_NOW,
		);
		const { results } = await env.DB.prepare(
			"SELECT id FROM voice_places WHERE account_id = 'acc_voice'",
		).all<{ id: string }>();
		expect(results).toEqual([{ id: "running" }]);
	});

	it("clears an Account's timeouts once their day is over (security M1)", async () => {
		await seedAccount("acc_slow", "slow@example.com", BASE_NOW - DAY_MS);
		await seedAccount("acc_slower", "slower@example.com", BASE_NOW - DAY_MS);
		await env.DB.batch([
			env.DB.prepare(
				"INSERT INTO voice_timeouts (account_id, window_start, seconds) VALUES ('acc_slow', ?1, 1800)",
			).bind(BASE_NOW - DAY_MS),
			env.DB.prepare(
				"INSERT INTO voice_timeouts (account_id, window_start, seconds) VALUES ('acc_slower', ?1, 1800)",
			).bind(BASE_NOW - DAY_MS + 1),
		]);
		await runDailyLifecycle(
			{ ...env, EMAIL: fakeEmail } as unknown as AccountEnv,
			BASE_NOW,
		);
		const { results } = await env.DB.prepare(
			"SELECT account_id FROM voice_timeouts",
		).all<{ account_id: string }>();
		expect(results).toEqual([{ account_id: "acc_slower" }]);
	});

	it("sends forced-switch emails at the switch and 7 days before paid time ends", async () => {
		const id = "acc_switch";
		const periodEnd = BASE_NOW + 20 * DAY_MS;
		await seedAccount(id, "switch@example.com", BASE_NOW - 10 * DAY_MS);
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, period_end, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?3, ?3)`,
		)
			.bind(id, periodEnd, BASE_NOW - 10 * DAY_MS)
			.run();

		// Switch BILLING_PROVIDER from polar to stripe.
		const switchedEnv = {
			...env,
			EMAIL: fakeEmail,
			BILLING_PROVIDER: "stripe",
		} as unknown as AccountEnv;

		// At switch (20 days before periodEnd): sends switch notice once.
		await runDailyLifecycle(switchedEnv, BASE_NOW);
		expect(mail.map((m) => m.subject)).toEqual([
			"Speeedy Plus has moved to a new payment provider",
		]);

		// 10 days before periodEnd: no duplicate.
		await runDailyLifecycle(switchedEnv, periodEnd - 10 * DAY_MS);
		expect(mail).toHaveLength(1);

		// 7 days before periodEnd: sends 7-day reminder once.
		await runDailyLifecycle(switchedEnv, periodEnd - 7 * DAY_MS);
		expect(mail.map((m) => m.subject)).toEqual([
			"Speeedy Plus has moved to a new payment provider",
			"7 days left on your current Speeedy Plus period",
		]);

		// 5 days before periodEnd: no duplicate.
		await runDailyLifecycle(switchedEnv, periodEnd - 5 * DAY_MS);
		expect(mail).toHaveLength(2);
	});

	it("does not starve newer ended accounts behind >50 idle ones, skips 30-day email after 7-day warning, and fails closed on ProviderError (security gate)", async () => {
		// Seed 55 already-notified ended Accounts in Day 5 (not yet actionable).
		for (let i = 0; i < 55; i++) {
			const id = `acc_idle_${i}`;
			await seedAccount(id, `idle${i}@example.com`, BASE_NOW - 40 * DAY_MS);
			await env.DB.prepare(
				`INSERT INTO billing_entitlements
				 (account_id, plan, status, provider, first_active_at, as_of, ended_at, ended_notified_at)
				 VALUES (?1, 'plus', 'ended', 'polar', ?2, ?3, ?3, ?3)`,
			)
				.bind(id, BASE_NOW - 40 * DAY_MS, BASE_NOW - 5 * DAY_MS)
				.run();
		}

		// Seed 1 newer ended Account at Day 24 with ended_notified_at still NULL:
		// must NOT be starved, and must get only the 7-day warning (never the 30-day email on Day 25).
		await seedAccount("acc_day24", "day24@example.com", BASE_NOW - 60 * DAY_MS);
		await env.DB.prepare(
			`INSERT INTO billing_entitlements
			 (account_id, plan, status, provider, first_active_at, as_of, ended_at)
			 VALUES (?1, 'plus', 'ended', 'polar', ?2, ?3, ?3)`,
		)
			.bind("acc_day24", BASE_NOW - 60 * DAY_MS, BASE_NOW - 24 * DAY_MS)
			.run();

		// Seed 1 Day-31 Account whose Polar erase fails (503): must stay in D1.
		await seedAccount("acc_fail", "fail@example.com", BASE_NOW - 60 * DAY_MS);
		await env.DB.prepare(
			`INSERT INTO billing_entitlements
			 (account_id, plan, status, provider, first_active_at, as_of, ended_at)
			 VALUES (?1, 'plus', 'ended', 'polar', ?2, ?3, ?3)`,
		)
			.bind("acc_fail", BASE_NOW - 60 * DAY_MS, BASE_NOW - 31 * DAY_MS)
			.run();
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, () =>
				HttpResponse.json({ detail: "down" }, { status: 503 }),
			),
		);

		const testEnv = { ...env, EMAIL: fakeEmail } as unknown as AccountEnv;
		await runDailyLifecycle(testEnv, BASE_NOW);
		expect(mail.map((m) => [m.to, m.subject])).toEqual([
			[
				"day24@example.com",
				"Your Speeedy server copy will be deleted in 7 days",
			],
		]);
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind("acc_fail")
				.first(),
		).not.toBeNull();

		// Day 25: no contradictory "30 days" email sent after the 7-day warning.
		await runDailyLifecycle(testEnv, BASE_NOW + DAY_MS);
		expect(mail).toHaveLength(1);
	});
});
