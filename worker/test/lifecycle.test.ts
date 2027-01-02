import {
	createExecutionContext,
	createScheduledController,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { PLANS } from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { type AccountEnv, accountR2Prefix } from "../src/account";
import { clock } from "../src/auth";
import { sweepBilling } from "../src/billing";
import {
	applyBillingEvent,
	hasPaid,
	plusEnded,
	recordCheckout,
} from "../src/billing/entitlement";
import type { SubscriptionState } from "../src/billing/provider";
import {
	DAILY_CRON,
	runDailyLifecycle,
	STALE_ANNOUNCEMENT_MS,
} from "../src/lifecycle";
import { documentR2Key, SYNC_PROTOCOL_CURRENT } from "../src/sync";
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
	network.use(
		http.get(`${POLAR}/customers/external/:id/state`, () =>
			HttpResponse.json({ active_subscriptions: [] }),
		),
	);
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
		const key = await endedAccount(id);
		const bucket = makeFakeBucket({ [key]: '{"text":"keep me"}' });
		const erasedAtPolar: string[] = [];
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				erasedAtPolar.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);

		const testEnv = {
			...env,
			EMAIL: fakeEmail,
			SYNC_BUCKET: bucket,
		} as unknown as AccountEnv;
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
				customerEmail: `${id}@example.com`,
			},
		});

		// Day 35: Account, entitlement, Sync data and R2 object are all intact.
		await runDailyLifecycle(testEnv, BASE_NOW + 35 * DAY_MS);
		expect(erasedAtPolar).toEqual([]);
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(id)
				.first(),
		).not.toBeNull();
		expect(await rowFor("sync_settings", id)).not.toBeNull();
		expect(await rowFor("billing_entitlements", id)).not.toBeNull();
		expect(bucket.store.has(key)).toBe(true);
		expect(mail).toHaveLength(1);
	});

	it("keeps a paid resubscription and its server copy when the checkout webhook was lost", async () => {
		const id = "resubscribed";
		const key = await endedAccount(id);
		const bucket = makeFakeBucket({ [key]: "keep" });
		const now = BASE_NOW + 30 * DAY_MS;
		// The checkout hold has expired. Only the provider saw the payment.
		await recordCheckout(env, id, "polar", BASE_NOW + 22 * DAY_MS);
		let erased = false;
		network.use(
			http.get(`${POLAR}/customers/external/:id/state`, () =>
				HttpResponse.json({
					active_subscriptions: [
						{
							id: "renewed",
							product_id: PLANS.plus.prices.polar.monthly.productId,
							status: "active",
							current_period_end: new Date(now + 22 * DAY_MS).toISOString(),
						},
					],
				}),
			),
			http.delete(`${POLAR}/customers/external/:id`, () => {
				erased = true;
				return new HttpResponse(null, { status: 204 });
			}),
		);
		const bindings = {
			...env,
			EMAIL: fakeEmail,
			SYNC_BUCKET: bucket,
		} as unknown as AccountEnv;
		await sweepBilling(bindings, now);
		await runDailyLifecycle(bindings, now);
		expect({
			erased,
			settings: !!(await rowFor("sync_settings", id)),
			document: bucket.store.has(key),
		}).toEqual({ erased: false, settings: true, document: true });
	});

	it("checks both providers before erasing either and retries unreadable or unplaced customers", async () => {
		const now = BASE_NOW + 30 * DAY_MS;
		for (const id of [
			"both",
			"unplaced",
			"unreadable",
			"down",
			"checkout",
			"ready",
		])
			await endedAccount(id);
		await recordCheckout(env, "both", "stripe", BASE_NOW);
		const erased: string[] = [];
		network.use(
			http.get("https://stripe.test/v1/customers/search", () =>
				HttpResponse.json({ data: [{ id: "cus" }] }),
			),
			http.get("https://stripe.test/v1/subscriptions", () =>
				HttpResponse.json({
					data: [
						{
							id: "renewed",
							status: "active",
							items: {
								data: [
									{ price: { id: PLANS.plus.prices.stripe.annual.productId } },
								],
							},
						},
					],
				}),
			),
			http.get(`${POLAR}/customers/external/:id/state`, async ({ params }) => {
				if (params.id === "unplaced")
					return HttpResponse.json({
						active_subscriptions: [{ id: "unknown" }],
					});
				if (params.id === "unreadable") return HttpResponse.json({});
				if (params.id === "down")
					return new HttpResponse(null, { status: 503 });
				if (params.id === "checkout")
					await recordCheckout(env, "checkout", "polar", now);
				return HttpResponse.json({ active_subscriptions: [] });
			}),
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				erased.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);
		await runDailyLifecycle(env, now);
		expect(erased).toEqual(["ready"]);
		expect(
			await env.DB.prepare(
				"SELECT provider, status FROM billing_entitlements WHERE account_id = 'both'",
			).first(),
		).toEqual({ provider: "stripe", status: "active" });
		expect(
			(
				await env.DB.prepare(
					"SELECT kind, ref FROM billing_alerts ORDER BY ref",
				).all()
			).results,
		).toEqual([
			{ kind: "unreadable", ref: "down" },
			{ kind: "unplaced", ref: "unknown" },
			{ kind: "unreadable", ref: "unreadable" },
		]);
		for (const id of ["both", "unplaced", "unreadable", "down", "checkout"])
			expect(await rowFor("sync_settings", id)).not.toBeNull();
		network.use(
			http.get(`${POLAR}/customers/external/:id/state`, () =>
				HttpResponse.json({ active_subscriptions: [] }),
			),
		);
		await runDailyLifecycle(env, now + DAY_MS);
		expect(erased.sort()).toEqual(["down", "ready", "unplaced", "unreadable"]);
	});

	it("keeps a Stripe trial or an incomplete customer search even when Polar is clear", async () => {
		const now = BASE_NOW + 30 * DAY_MS;
		for (const id of ["stripe_trial", "incomplete"]) {
			await endedAccount(id);
			await recordCheckout(env, id, "stripe", BASE_NOW);
		}
		const erased: string[] = [];
		network.use(
			http.get("https://stripe.test/v1/customers/search", ({ request }) =>
				HttpResponse.json(
					new URL(request.url).searchParams.get("query")?.includes("incomplete")
						? { data: [], has_more: true }
						: { data: [{ id: "cus_trial" }] },
				),
			),
			http.get("https://stripe.test/v1/subscriptions", ({ request }) =>
				HttpResponse.json({
					data:
						new URL(request.url).searchParams.get("status") === "trialing"
							? [
									{
										id: "trial",
										status: "trialing",
										items: {
											data: [
												{
													price: {
														id: PLANS.plus.prices.stripe.monthly.productId,
													},
												},
											],
										},
									},
								]
							: [],
				}),
			),
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				erased.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);
		await runDailyLifecycle(
			{ ...env, EMAIL: fakeEmail } as unknown as AccountEnv,
			now,
		);
		expect(erased).toEqual([]);
		expect(
			await env.DB.prepare(
				"SELECT status FROM billing_entitlements WHERE account_id = 'stripe_trial'",
			).first("status"),
		).toBe("active");
		expect(await rowFor("billing_alerts", "incomplete")).not.toBeNull();
	});

	it("clears the Sync copy after a Plus trial ends even when AI use keeps the Account", async () => {
		const id = "ended_trial";
		const key = await endedAccount(id);
		const bucket = makeFakeBucket({ [key]: "expired" });
		// Polar grants Sync during a trial. No paid period ever set first_active_at.
		await env.DB.batch([
			env.DB.prepare(
				"UPDATE billing_entitlements SET first_active_at = NULL, ended_at = NULL WHERE account_id = ?1",
			).bind(id),
			env.DB.prepare(
				`INSERT INTO ai_actions (id, account_id, kind, period_key, state, created_at, lease_until)
				 VALUES ('quiz', ?1, 'quiz', 'day:2026-12-09', 'used', ?2, ?2)`,
			).bind(id, BASE_NOW),
		]);
		await recordCheckout(env, id, "polar", BASE_NOW - 7 * DAY_MS);
		network.use(
			http.get(`${POLAR}/customers/external/:id/state`, () =>
				HttpResponse.json({ active_subscriptions: [] }),
			),
			http.delete(
				`${POLAR}/customers/external/:id`,
				() => new HttpResponse(null, { status: 204 }),
			),
		);
		const bindings = {
			...env,
			EMAIL: fakeEmail,
			SYNC_BUCKET: bucket,
		} as unknown as AccountEnv;
		await sweepBilling(bindings, BASE_NOW);
		await runDailyLifecycle(bindings, BASE_NOW);
		await runDailyLifecycle(bindings, BASE_NOW + 31 * DAY_MS);
		expect(await rowFor("auth_sessions", id)).not.toBeNull();
		expect({
			settings: !!(await rowFor("sync_settings", id)),
			document: bucket.store.has(key),
		}).toEqual({ settings: false, document: false });
	});

	it.each(["event", "lapse"])(
		"keeps a trial Account through cleanup without marking it paid (%s)",
		async (end) => {
			const id = "trial";
			await seedAccount(id, "trial@example.com", BASE_NOW - 8 * DAY_MS);
			const state: SubscriptionState = {
				plan: "plus",
				status: "active",
				periodEnd: BASE_NOW - 3 * DAY_MS,
				cancelAtPeriodEnd: false,
				subscriptionId: "trial",
				paying: false,
				unplaced: [],
				customerEmail: null,
			};
			await applyBillingEvent(env, "polar", {
				kind: "started",
				accountId: id,
				asOf: BASE_NOW - 7 * DAY_MS,
				state,
			});
			await recordCheckout(env, id, "polar", BASE_NOW - 8 * DAY_MS);
			if (end === "event")
				await applyBillingEvent(env, "polar", {
					kind: "ended",
					accountId: id,
					asOf: BASE_NOW,
					state: { ...state, status: "ended", periodEnd: null },
				});
			const bindings = { ...env, EMAIL: fakeEmail } as unknown as AccountEnv;
			network.use(
				http.delete(
					`${POLAR}/customers/external/:id`,
					() => new HttpResponse(null, { status: 204 }),
				),
			);
			await runDailyLifecycle(bindings, BASE_NOW);
			await sweepBilling(bindings, BASE_NOW);
			expect(await plusEnded(env, id, BASE_NOW)).toEqual({
				endedAt: BASE_NOW,
				keptUntil: BASE_NOW + 30 * DAY_MS,
			});
			await runDailyLifecycle(bindings, BASE_NOW + 30 * DAY_MS - 1);
			expect(await rowFor("billing_customers", id)).not.toBeNull();
			expect(mail).toHaveLength(2);
			expect(JSON.stringify(mail)).not.toMatch(/paid|resubscribe/i);
			await runDailyLifecycle(bindings, BASE_NOW + 30 * DAY_MS);
			await runDailyLifecycle(bindings, BASE_NOW + 31 * DAY_MS);
			expect(await rowFor("billing_entitlements", id)).toBeNull();
			expect(
				await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
					.bind(id)
					.first(),
			).not.toBeNull();
			expect(await hasPaid(env, id)).toBe(false);
		},
	);

	it("holds the 30-day deletion while a fresh checkout is open, then clears only Plus data once the hold expires", async () => {
		const id = "acc_checkout_hold";
		const key = await endedAccount(id);
		const bucket = makeFakeBucket({ [key]: '{"text":"hold me"}' });
		const erasedAtPolar: string[] = [];
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				erasedAtPolar.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);
		const testEnv = {
			...env,
			EMAIL: fakeEmail,
			SYNC_BUCKET: bucket,
		} as unknown as AccountEnv;

		// Day 29: reader opens a new checkout, which holds deletion for 7 days.
		await recordCheckout(env, id, "polar", BASE_NOW + 29 * DAY_MS);
		await runDailyLifecycle(testEnv, BASE_NOW + 30 * DAY_MS);
		expect(erasedAtPolar).toEqual([]);
		expect(await rowFor("sync_settings", id)).not.toBeNull();
		expect(await rowFor("billing_entitlements", id)).not.toBeNull();
		expect(bucket.store.has(key)).toBe(true);

		// Day 36 (7 days after checkout opened without paying): Plus data goes, Account stays.
		await runDailyLifecycle(testEnv, BASE_NOW + 36 * DAY_MS);
		expect(erasedAtPolar).toEqual([id]);
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(id)
				.first(),
		).not.toBeNull();
		expect(await rowFor("auth_sessions", id)).not.toBeNull();
		expect(await rowFor("sync_settings", id)).toBeNull();
		expect(await rowFor("billing_entitlements", id)).toBeNull();
		expect(bucket.store.has(key)).toBe(false);
	});

	it("strips all Plus features from the surviving free Account after Day 30 while keeping its Sign-in and export working (security gate)", async () => {
		const id = "acc_former_plus";
		const token = "former-plus-session-token";
		const hashBuf = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(token),
		);
		const sessionId = [...new Uint8Array(hashBuf)]
			.map((b) => b.toString(16).padStart(2, "0"))
			.join("");
		const key = await endedAccount(id);
		await env.DB.prepare(
			"UPDATE auth_sessions SET id = ?2 WHERE account_id = ?1",
		)
			.bind(id, sessionId)
			.run();
		network.use(
			http.delete(
				`${POLAR}/customers/external/:id`,
				() => new HttpResponse(null, { status: 204 }),
			),
		);
		const bucket = makeFakeBucket({ [key]: '{"text":"gone"}' });
		const day30 = BASE_NOW + 30 * DAY_MS;
		await runDailyLifecycle(
			{
				...env,
				EMAIL: fakeEmail,
				SYNC_BUCKET: bucket,
			} as unknown as AccountEnv,
			day30,
		);

		vi.spyOn(clock, "now").mockReturnValue(day30 + 1000);
		const cookie = `__Host-speeedy_session=${token}`;
		const fetchAsReader = async (
			path: string,
			method = "GET",
			body?: unknown,
			extraHeaders: Record<string, string> = {},
		) => {
			const headers: Record<string, string> = {
				cookie,
				"cf-connecting-ip": "198.51.100.77",
				...extraHeaders,
			};
			if (method !== "GET") {
				headers.origin = "https://speeedy.app";
				headers["sec-fetch-site"] = "same-origin";
				headers["content-type"] = "application/json";
			}
			const ctx = createExecutionContext();
			const res = await worker.fetch(
				new Request(`https://speeedy.app${path}`, {
					method,
					headers,
					body: body === undefined ? undefined : JSON.stringify(body),
				}) as Parameters<typeof worker.fetch>[0],
				{ ...env, EMAIL: fakeEmail, SYNC_BUCKET: bucket } as unknown as Env,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			return res;
		};

		// Sign-in still works and Download my data works.
		expect((await fetchAsReader("/api/auth/sign-ins")).status).toBe(200);
		expect((await fetchAsReader("/api/account/export")).status).toBe(200);

		// Plan is free with zero Voice Hours and Sync/Server Voices off.
		const planRes = await fetchAsReader("/api/plan");
		expect(planRes.status).toBe(200);
		const plan = (await planRes.json()) as {
			plan: string;
			features: Record<string, boolean>;
			limits: { voiceHoursPerMonth: number };
		};
		expect(plan.plan).toBe("free");
		expect(plan.features.sync).toBe(false);
		expect(plan.features.serverVoices).toBe(false);
		expect(plan.limits.voiceHoursPerMonth).toBe(0);

		// Paid routes refuse the former Plus reader.
		expect(
			(
				await fetchAsReader("/api/voice/speak", "POST", {
					text: "Hello.",
					voice: "af_heart",
				})
			).status,
		).toBe(403);
		expect(
			(
				await fetchAsReader("/api/sync/pull", "GET", undefined, {
					"x-sync-protocol": String(SYNC_PROTOCOL_CURRENT),
				})
			).status,
		).toBe(403);
		expect(
			(await fetchAsReader("/api/billing/portal", "POST", {})).status,
		).toBe(404);
	});

	it("scopes pending R2 erasure to the old Sync generation so a retry never wipes a later resubscription", async () => {
		const id = "acc_r2_gen";
		const oldKey = await endedAccount(id);
		const newKey = documentR2Key(id, "resubbed", "doc");
		network.use(
			http.delete(
				`${POLAR}/customers/external/:id`,
				() => new HttpResponse(null, { status: 204 }),
			),
		);
		let failDelete = true;
		const store = new Map<string, string>([
			[oldKey, '{"text":"old"}'],
			[newKey, '{"text":"new"}'],
		]);
		const bucket = {
			store,
			async list(opts: { prefix?: string; cursor?: string; limit?: number }) {
				const prefix = opts.prefix ?? "";
				const keys = [...store.keys()]
					.filter((k) => k.startsWith(prefix))
					.sort();
				return {
					objects: keys.map((key) => ({ key })),
					truncated: false,
					cursor: undefined,
				};
			},
			async delete(keys: string | string[]) {
				if (failDelete) throw new Error("r2 down");
				for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
			},
		};
		const testEnv = {
			...env,
			EMAIL: fakeEmail,
			SYNC_BUCKET: bucket,
		} as unknown as AccountEnv;

		// Day 30: R2 fails, leaving the old generation queued in pending_r2_erasures.
		await runDailyLifecycle(testEnv, BASE_NOW + 30 * DAY_MS);
		expect(store.has(oldKey)).toBe(true);
		expect(store.has(newKey)).toBe(true);

		// Day 31: R2 recovers; retry deletes ONLY the old generation, never the new one.
		failDelete = false;
		await runDailyLifecycle(testEnv, BASE_NOW + 31 * DAY_MS);
		expect(store.has(oldKey)).toBe(false);
		expect(store.has(newKey)).toBe(true);
	});

	it("retries erasure when R2 was unbound on the day the server copy expired", async () => {
		const key = await endedAccount("unbound");
		const bucket = makeFakeBucket({ [key]: "expired" });
		network.use(
			http.delete(
				`${POLAR}/customers/external/:id`,
				() => new HttpResponse(null, { status: 204 }),
			),
		);
		const bindings = {
			...env,
			EMAIL: fakeEmail,
			SYNC_BUCKET: undefined,
		} as unknown as AccountEnv;
		await runDailyLifecycle(bindings, BASE_NOW + 30 * DAY_MS);
		await runDailyLifecycle(
			{ ...bindings, SYNC_BUCKET: bucket } as unknown as AccountEnv,
			BASE_NOW + 31 * DAY_MS,
		);
		expect(bucket.store.has(key)).toBe(false);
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
