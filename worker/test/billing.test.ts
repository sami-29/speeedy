import {
	createExecutionContext,
	createScheduledController,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	LAUNCH_DISCOUNT_UNTIL,
	PLANS,
	TURNSTILE_ACTION,
} from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { clock, requireSession } from "../src/auth";
import { polarProvider } from "../src/billing/polar";
import { network } from "./network";
import { acceptAll, POSTHOG_CAPTURE_URL, readCapture } from "./posthog-capture";

const POLAR = "https://polar.test/v1";
const SITE = "https://speeedy.app";
// The vitest binding's webhook secret: Standard Webhooks, "whsec_" then the base64 key.
const WEBHOOK_KEY = "polar-webhook-test-key-0123456789";

// Product IDs from PLANS, as Polar reports them.
const ANNUAL = PLANS.plus.prices.polar.annual.productId;
const MONTHLY = PLANS.plus.prices.polar.monthly.productId;
const LAUNCH_DISCOUNT = PLANS.plus.prices.polar.annualLaunch.discountId;

interface Mail {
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

/** What Polar's Customer State says now, by external customer ID. */
let polarState: Map<
	string,
	{ email?: string; active_subscriptions: unknown[] }
>;
/** The bodies of the checkouts the Worker asked Polar for. */
let checkouts: Record<string, unknown>[];
/** Server events sent to PostHog. */
let events: { event: string; properties: Record<string, unknown> }[];

beforeEach(() => {
	mail = [];
	polarState = new Map();
	checkouts = [];
	events = [];
	network.use(
		http.post(POSTHOG_CAPTURE_URL, async ({ request }) => {
			events.push(...((await readCapture(request)).batch as typeof events));
			return acceptAll();
		}),
		http.post(`${POLAR}/checkouts/`, async ({ request }) => {
			checkouts.push((await request.json()) as Record<string, unknown>);
			const id = `chk_${checkouts.length}`;
			// Polar's checkouts expire 24 hours after they open.
			return HttpResponse.json({
				id,
				url: `https://sandbox.polar.sh/checkout/${id}`,
				expires_at: new Date(clock.now() + 24 * 60 * 60 * 1000).toISOString(),
			});
		}),
		http.post("https://challenges.cloudflare.com/turnstile/v0/siteverify", () =>
			HttpResponse.json({
				success: true,
				hostname: "speeedy.app",
				action: TURNSTILE_ACTION,
			}),
		),
		http.get(`${POLAR}/customers/external/:id/state`, ({ params }) => {
			const state = polarState.get(String(params.id));
			return state
				? HttpResponse.json({ external_id: params.id, ...state })
				: HttpResponse.json({ detail: "Not found" }, { status: 404 });
		}),
	);
});
afterEach(() => vi.restoreAllMocks());

let ips = 0;
async function call(
	path: string,
	init: RequestInit & {
		cookie?: string;
		bindings?: Record<string, unknown>;
	} = {},
): Promise<Response> {
	ips += 1;
	const headers = new Headers(init.headers);
	headers.set(
		"cf-connecting-ip",
		`198.51.${ips % 256}.${Math.floor(ips / 256)}`,
	);
	if (init.cookie) headers.set("cookie", init.cookie);
	const ctx = createExecutionContext();
	const response = await worker.fetch(
		new Request(`${SITE}${path}`, { ...init, headers }) as Request<
			unknown,
			IncomingRequestCfProperties
		>,
		{
			...env,
			EMAIL: fakeEmail as unknown as SendEmail,
			// One key for every Account: this file opens more checkouts in a minute than it
			// allows, so it is open here and refused only where a test says so.
			BILLING_GLOBAL_LIMITER: { limit: async () => ({ success: true }) },
			...init.bindings,
		} as Env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return response;
}

const postJson = (
	path: string,
	body: unknown,
	cookie?: string,
	bindings?: Record<string, unknown>,
) =>
	call(path, {
		method: "POST",
		headers: { "content-type": "application/json", origin: SITE },
		body: JSON.stringify(body),
		cookie,
		bindings,
	});

let readers = 0;
/** Signs a new reader in through auth's own routes; returns their cookie and Account ID. */
async function signedIn(): Promise<{
	cookie: string;
	accountId: string;
	email: string;
}> {
	readers += 1;
	const email = `buyer${readers}@example.com`;
	await postJson("/api/auth/code", { email, turnstile: "token" });
	const code = mail.at(-1)?.subject.match(/\d{6}/)?.[0];
	const response = await postJson("/api/auth/verify", {
		email,
		code,
		surface: "web",
	});
	const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	const session = await requireSession(
		new Request(`${SITE}/api/plan`, { headers: { cookie } }),
	);
	if (!session) throw new Error("sign-in failed");
	return { cookie, accountId: session.account.id, email };
}

const planFor = async (cookie: string) =>
	((await (await call("/api/plan", { cookie })).json()) as { plan: string })
		.plan;

const encoder = new TextEncoder();
const base64 = (bytes: ArrayBuffer) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)));

let deliveries = 0;
/** Polar's delivery of one event, signed the Standard Webhooks way. */
async function polarWebhook(
	type: string,
	data: unknown,
	options: { key?: string; at?: number } = {},
): Promise<Response> {
	const { headers, body } = await signedDelivery(type, data, options);
	return call("/api/billing/webhook/polar", { method: "POST", headers, body });
}

async function signedDelivery(
	type: string,
	data: unknown,
	{ key = WEBHOOK_KEY, at = Date.now() }: { key?: string; at?: number } = {},
): Promise<{ headers: Record<string, string>; body: string }> {
	deliveries += 1;
	const id = `msg_${deliveries}`;
	const timestamp = String(Math.floor(at / 1000));
	const body = JSON.stringify({ type, timestamp: new Date(at), data });
	const hmac = await crypto.subtle.importKey(
		"raw",
		encoder.encode(key),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = base64(
		await crypto.subtle.sign(
			"HMAC",
			hmac,
			encoder.encode(`${id}.${timestamp}.${body}`),
		),
	);
	return {
		headers: {
			"content-type": "application/json",
			"webhook-id": id,
			"webhook-timestamp": timestamp,
			"webhook-signature": `v1,${signature}`,
		},
		body,
	};
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * What the owner finds in D1's alert table (review S-H1: no Workers Logs, which would keep
 * readers' IPs). Each test that reads it empties it first: D1 lives for the whole file.
 */
const alerts = async () =>
	(
		await env.DB.prepare(
			"SELECT kind, provider, ref, account_id FROM billing_alerts ORDER BY kind, ref",
		).all()
	).results;
const clearAlerts = () => env.DB.prepare("DELETE FROM billing_alerts").run();

/** One of Customer State's active subscriptions. */
const subscription = (
	productId: string,
	extra: Record<string, unknown> = {},
) => ({
	id: `sub_${productId}`,
	status: "active",
	product_id: productId,
	current_period_end: new Date(Date.now() + 365 * DAY).toISOString(),
	cancel_at_period_end: false,
	...extra,
});

describe("plan (ticket 48)", () => {
	it("gives a signed-in Account without Plus the free plan, and restarts its cookie's year", async () => {
		const { cookie } = await signedIn();
		const response = await call("/api/plan", { cookie });
		expect(response.status).toBe(200);
		expect(((await response.json()) as { plan: string }).plan).toBe("free");
		expect(response.headers.get("set-cookie")?.split(";")[0]).toBe(cookie);
	});

	it("gives an Account Plus once Polar reports its subscription", async () => {
		const { cookie, accountId } = await signedIn();
		polarState.set(accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		const response = await polarWebhook("subscription.active", {
			customer: { external_id: accountId },
		});
		expect(response.status).toBe(202);
		expect(await planFor(cookie)).toBe("plus");
	});
});

describe("Polar webhooks (ticket 48)", () => {
	it("changes nothing for a delivery not signed with the endpoint's secret, or replayed late", async () => {
		const { cookie, accountId } = await signedIn();
		polarState.set(accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		const data = { customer: { external_id: accountId } };
		expect(
			(await polarWebhook("subscription.active", data, { key: "another-key" }))
				.status,
		).toBe(403);
		expect(
			(
				await polarWebhook("subscription.active", data, {
					at: Date.now() - 10 * 60 * 1000,
				})
			).status,
		).toBe(403);
		const unsigned = await call("/api/billing/webhook/polar", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ type: "subscription.active", data }),
		});
		expect(unsigned.status).toBe(403);
		expect(await planFor(cookie)).toBe("free");
	});

	it("ends in the newest state when Polar's events arrive out of order", async () => {
		const { cookie, accountId } = await signedIn();
		const data = { customer: { external_id: accountId } };
		polarState.set(accountId, {
			active_subscriptions: [subscription(MONTHLY)],
		});
		await polarWebhook("subscription.active", data);
		expect(await planFor(cookie)).toBe("plus");

		// Revoked; then the earlier "active" delivery comes again, late.
		polarState.set(accountId, { active_subscriptions: [] });
		expect((await polarWebhook("subscription.revoked", data)).status).toBe(202);
		expect((await polarWebhook("subscription.active", data)).status).toBe(202);
		expect(await planFor(cookie)).toBe("free");
	});

	it("keeps the newer of two reads of Polar that finish in the wrong order", async () => {
		const { cookie, accountId } = await signedIn();
		const data = { customer: { external_id: accountId } };
		// The first read sees Plus and is slow; the second sees it revoked and is quick.
		let reads = 0;
		network.use(
			http.get(`${POLAR}/customers/external/:id/state`, async () => {
				reads += 1;
				if (reads === 1) {
					await new Promise((resolve) => setTimeout(resolve, 200));
					return HttpResponse.json({
						active_subscriptions: [subscription(ANNUAL)],
					});
				}
				return HttpResponse.json({ active_subscriptions: [] });
			}),
		);
		const slow = polarWebhook("subscription.active", data);
		await new Promise((resolve) => setTimeout(resolve, 50));
		await polarWebhook("subscription.revoked", data);
		await slow;
		expect(reads).toBe(2);
		expect(await planFor(cookie)).toBe("free");
	});

	it("acknowledges an event for an Account that no longer exists, and stores nothing", async () => {
		const gone = crypto.randomUUID();
		polarState.set(gone, { active_subscriptions: [subscription(ANNUAL)] });
		const response = await polarWebhook("subscription.active", {
			customer: { external_id: gone },
		});
		expect(response.status).toBe(202);
	});

	it("acknowledges events about nothing Speeedy tracks without asking Polar", async () => {
		let reads = 0;
		network.use(
			http.get(`${POLAR}/customers/external/:id/state`, () => {
				reads += 1;
				return HttpResponse.json({ active_subscriptions: [] });
			}),
		);
		expect(
			(
				await polarWebhook("checkout.created", {
					customer: { external_id: "x" },
				})
			).status,
		).toBe(202);
		expect(
			(await polarWebhook("subscription.active", { customer: {} })).status,
		).toBe(202);
		expect(reads).toBe(0);
	});

	it("answers 502 when Polar cannot be read, so Polar delivers again, and keeps Plus as it was", async () => {
		const { cookie, accountId } = await signedIn();
		const data = { customer: { external_id: accountId } };
		polarState.set(accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		await polarWebhook("subscription.active", data);
		network.use(
			http.get(`${POLAR}/customers/external/:id/state`, () =>
				HttpResponse.json({ detail: "down" }, { status: 503 }),
			),
		);
		expect((await polarWebhook("subscription.revoked", data)).status).toBe(502);
		expect(await planFor(cookie)).toBe("plus");
	});
});

describe("checkout (ticket 48)", () => {
	const LAUNCH = LAUNCH_DISCOUNT;
	const inWindow = {
		LAUNCH_DISCOUNT_UNTIL: new Date(Date.now() + DAY).toISOString(),
	};

	it("opens Polar's hosted checkout for the signed-in Account, annual first, then monthly", async () => {
		const { cookie, accountId } = await signedIn();
		const response = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			cookie,
			{ LAUNCH_DISCOUNT_UNTIL: "" },
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			url: "https://sandbox.polar.sh/checkout/chk_1",
		});
		expect(checkouts).toHaveLength(1);
		expect(checkouts[0]).toMatchObject({
			products: [ANNUAL, MONTHLY],
			external_customer_id: accountId,
			customer_email: `buyer${readers}@example.com`,
			success_url: `${SITE}/account/checkout/return`,
		});
		// No launch window is set.
		expect(checkouts[0]).not.toHaveProperty("discount_id");
	});

	it("asks no one to pay without a Sign-in, the 18+ tick, or from another site", async () => {
		const { cookie } = await signedIn();
		expect(
			(await postJson("/api/billing/checkout", { adult: true })).status,
		).toBe(401);
		expect((await postJson("/api/billing/checkout", {}, cookie)).status).toBe(
			400,
		);
		expect(
			(await postJson("/api/billing/checkout", { adult: "yes" }, cookie))
				.status,
		).toBe(400);
		const foreign = await call("/api/billing/checkout", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: "https://evil.example",
			},
			body: JSON.stringify({ adult: true }),
			cookie,
		});
		expect(foreign.status).toBe(403);
		expect(checkouts).toHaveLength(0);
	});

	it("pre-applies the launch discount during its window, once per Account", async () => {
		const first = await signedIn();
		await postJson(
			"/api/billing/checkout",
			{ adult: true },
			first.cookie,
			inWindow,
		);
		expect(checkouts[0]?.discount_id).toBe(LAUNCH);

		// The window has closed.
		const late = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, late.cookie, {
			LAUNCH_DISCOUNT_UNTIL: new Date(Date.now() - 1000).toISOString(),
		});
		expect(checkouts[1]).not.toHaveProperty("discount_id");

		// An Account that has had Plus pays the annual price.
		const back = await signedIn();
		polarState.set(back.accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		await polarWebhook("subscription.active", {
			customer: { external_id: back.accountId },
		});
		polarState.set(back.accountId, { active_subscriptions: [] });
		await polarWebhook("subscription.revoked", {
			customer: { external_id: back.accountId },
		});
		await postJson(
			"/api/billing/checkout",
			{ adult: true },
			back.cookie,
			inWindow,
		);
		expect(checkouts[2]).not.toHaveProperty("discount_id");
	});

	it("is deployed with the end moment the pages show (ticket 136)", () => {
		expect(env.LAUNCH_DISCOUNT_UNTIL).toBe(LAUNCH_DISCOUNT_UNTIL);
	});

	it("still offers the launch discount to an Account whose earlier checkout was never paid", async () => {
		const { cookie, accountId } = await signedIn();
		// Polar made the customer at the first checkout; nothing was bought.
		polarState.set(accountId, { active_subscriptions: [] });
		await polarWebhook("customer.state_changed", { external_id: accountId });
		await postJson("/api/billing/checkout", { adult: true }, cookie, inWindow);
		expect(checkouts[0]?.discount_id).toBe(LAUNCH);
	});

	it("sends no second checkout to an Account that has Plus", async () => {
		const { cookie, accountId } = await signedIn();
		polarState.set(accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		await polarWebhook("subscription.active", {
			customer: { external_id: accountId },
		});
		const response = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			cookie,
		);
		expect(response.status).toBe(409);
		expect(checkouts).toHaveLength(0);
	});

	it("sends checkout_started with whether the launch price was offered", async () => {
		const { cookie } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie, inWindow);
		const started = events.filter((e) => e.event === "checkout_started");
		expect(started).toHaveLength(1);
		expect(started[0]?.properties).toMatchObject({ offer: "launch" });
		expect(JSON.stringify(started)).not.toContain("example.com");
	});

	it("answers 502 when Polar cannot open a checkout", async () => {
		const { cookie } = await signedIn();
		network.use(
			http.post(`${POLAR}/checkouts/`, () =>
				HttpResponse.json({ detail: "down" }, { status: 500 }),
			),
		);
		const response = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			cookie,
		);
		expect(response.status).toBe(502);
		expect(events.filter((e) => e.event === "checkout_started")).toHaveLength(
			0,
		);
	});
});

describe("billing portal (ticket 48)", () => {
	let sessions: Record<string, unknown>[];
	beforeEach(() => {
		sessions = [];
		network.use(
			http.post(`${POLAR}/customer-sessions/`, async ({ request }) => {
				sessions.push((await request.json()) as Record<string, unknown>);
				return HttpResponse.json({
					token: "polar_cst_1",
					customer_portal_url:
						"https://sandbox.polar.sh/speeedy/portal?customer_session_token=polar_cst_1",
				});
			}),
		);
	});

	it("opens a fresh portal link for a subscriber, coming back to the account page", async () => {
		const { cookie, accountId } = await signedIn();
		polarState.set(accountId, {
			active_subscriptions: [subscription(MONTHLY)],
		});
		await polarWebhook("subscription.active", {
			customer: { external_id: accountId },
		});
		const response = await postJson("/api/billing/portal", {}, cookie);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			url: "https://sandbox.polar.sh/speeedy/portal?customer_session_token=polar_cst_1",
		});
		expect(sessions).toEqual([
			{ external_customer_id: accountId, return_url: `${SITE}/account` },
		]);
	});

	it("opens the portal of the provider that holds the subscription, never Polar's for another's (ADR 0002)", async () => {
		const { cookie, accountId } = await signedIn();
		// A subscriber from after a switch to Stripe opens Stripe's portal, never Polar's.
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, as_of)
			 VALUES (?1, 'plus', 'active', 'stripe', ?2)`,
		)
			.bind(accountId, Date.now())
			.run();
		network.use(
			http.get("https://stripe.test/v1/customers/search", () =>
				HttpResponse.json({
					data: [{ id: "cus_stripe_1", metadata: { account_id: accountId } }],
				}),
			),
			http.post("https://stripe.test/v1/billing_portal/sessions", () =>
				HttpResponse.json({
					id: "bps_1",
					url: "https://billing.stripe.com/p/session/bps_1",
				}),
			),
		);
		const response = await postJson("/api/billing/portal", {}, cookie);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			url: "https://billing.stripe.com/p/session/bps_1",
		});
		expect(sessions).toHaveLength(0);
	});

	it("opens the portal for a subscriber even when the flood limit for every Account is spent (review S-M1)", async () => {
		const { cookie, accountId } = await signedIn();
		polarState.set(accountId, {
			active_subscriptions: [subscription(MONTHLY)],
		});
		await polarWebhook("subscription.active", {
			customer: { external_id: accountId },
		});
		const response = await postJson("/api/billing/portal", {}, cookie, {
			BILLING_GLOBAL_LIMITER: {
				limit: async ({ key }: { key: string }) => ({
					success: key !== "global",
				}),
			},
		});
		expect(response.status).toBe(200);
		expect(sessions).toHaveLength(1);
	});

	it("has no portal for a reader who is signed out or never subscribed", async () => {
		const { cookie } = await signedIn();
		expect((await postJson("/api/billing/portal", {})).status).toBe(401);
		expect((await postJson("/api/billing/portal", {}, cookie)).status).toBe(
			404,
		);
		expect(sessions).toHaveLength(0);
	});
});

describe("Polar adapter (ticket 48)", () => {
	const polar = () => polarProvider(env);
	const parse = async (type: string, data: Record<string, unknown>) => {
		const { headers, body } = await signedDelivery(type, data);
		return polar().parseWebhook(
			new Request(`${SITE}/api/billing/webhook/polar`, {
				method: "POST",
				headers,
				body,
			}),
		);
	};

	it("names each lifecycle step the way every provider will", async () => {
		const id = crypto.randomUUID();
		polarState.set(id, { active_subscriptions: [subscription(ANNUAL)] });
		const customer = { external_id: id };
		const kinds = [];
		for (const [type, data] of [
			["subscription.active", { customer }],
			["order.paid", { customer, billing_reason: "subscription_cycle" }],
			["order.paid", { customer, billing_reason: "purchase" }],
			["subscription.canceled", { customer, cancel_at_period_end: true }],
			["subscription.uncanceled", { customer }],
			["subscription.revoked", { customer }],
			["order.refunded", { customer }],
			["customer.state_changed", { external_id: id }],
		] as const) {
			const parsed = await parse(type, data);
			kinds.push(parsed.verified && parsed.event?.kind);
		}
		expect(kinds).toEqual([
			"started",
			"renewed",
			"changed",
			"cancel_scheduled",
			"changed",
			"ended",
			"refunded",
			"changed",
		]);
	});

	it("reads the state from Polar, whatever the event's own payload says", async () => {
		const id = crypto.randomUUID();
		const end = "2027-12-07T09:00:00.000Z";
		polarState.set(id, {
			email: "reader@example.com",
			active_subscriptions: [
				subscription("polar_supporter_product", {}),
				subscription(ANNUAL, {
					id: "sub_9",
					current_period_end: end,
					cancel_at_period_end: true,
				}),
			],
		});
		const parsed = await parse("subscription.revoked", {
			customer: { external_id: id },
			status: "canceled",
		});
		expect(parsed.verified && parsed.event?.state).toEqual({
			plan: "plus",
			status: "active",
			periodEnd: Date.parse(end),
			cancelAtPeriodEnd: true,
			subscriptionId: "sub_9",
			paying: true,
			// Not Plus, and not a product the adapter knows: an erase would cancel it.
			unplaced: [{ kind: "subscription", id: "sub_polar_supporter_product" }],
			customerEmail: "reader@example.com",
		});
	});

	it("gives the customer record the Account's new email address", async () => {
		const requests: { url: string; body: unknown }[] = [];
		network.use(
			http.patch(`${POLAR}/customers/external/:id`, async ({ request }) => {
				requests.push({ url: request.url, body: await request.json() });
				return HttpResponse.json({ id: "cus_1" });
			}),
		);
		await polar().updateCustomerEmail("acc-1", "new@example.com");
		expect(requests).toEqual([
			{
				url: `${POLAR}/customers/external/acc-1`,
				body: { email: "new@example.com" },
			},
		]);
	});

	it("erases the customer: subscriptions end now and the record is anonymized", async () => {
		const urls: string[] = [];
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, ({ request }) => {
				urls.push(request.url);
				return urls.length === 1
					? new HttpResponse(null, { status: 204 })
					: HttpResponse.json({ detail: "Not found" }, { status: 404 });
			}),
		);
		await polar().eraseCustomer("acc-2");
		// Erasing again is not an error: the customer is already gone.
		await polar().eraseCustomer("acc-2");
		expect(urls).toEqual([
			`${POLAR}/customers/external/acc-2?anonymize=true`,
			`${POLAR}/customers/external/acc-2?anonymize=true`,
		]);
	});

	it("sends every request with the organization token and the pinned API version", async () => {
		const seen: Record<string, string | null>[] = [];
		network.use(
			http.patch(`${POLAR}/customers/external/:id`, ({ request }) => {
				seen.push({
					authorization: request.headers.get("authorization"),
					version: request.headers.get("polar-version"),
				});
				return HttpResponse.json({});
			}),
		);
		await polar().updateCustomerEmail("acc-3", "a@example.com");
		expect(seen).toEqual([
			{ authorization: "Bearer polar_test_token", version: "2026-10" },
		]);
	});
});

describe("retention (ticket 48)", () => {
	const START = Date.UTC(2027, 0, 4, 9, 0);
	const sweepAt = (ms: number) =>
		worker.scheduled(
			createScheduledController({ scheduledTime: ms, cron: "* * * * *" }),
			env,
		);
	const at = (ms: number) => vi.spyOn(clock, "now").mockReturnValue(ms);
	const stillThere = async (cookie: string) =>
		(await requireSession(
			new Request(`${SITE}/api/plan`, { headers: { cookie } }),
		)) !== null;

	it("keeps an Account that has paid past the 7 days, and still deletes one that only opened a checkout", async () => {
		at(START);
		const paid = await signedIn();
		const browsed = await signedIn();
		polarState.set(paid.accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		await polarWebhook(
			"subscription.active",
			{ customer: { external_id: paid.accountId } },
			{ at: START },
		);
		polarState.set(browsed.accountId, { active_subscriptions: [] });
		await polarWebhook(
			"customer.state_changed",
			{ external_id: browsed.accountId },
			{ at: START },
		);

		at(START + 8 * DAY);
		await sweepAt(START + 8 * DAY);
		expect(await stillThere(paid.cookie)).toBe(true);
		expect(await stillThere(browsed.cookie)).toBe(false);
	});
});

describe("security gate fixes (ticket 48)", () => {
	it("takes at most 5 checkout or portal calls a minute from one Account (H3)", async () => {
		const { cookie } = await signedIn();
		const statuses: number[] = [];
		for (let i = 0; i < 4; i++)
			statuses.push(
				(await postJson("/api/billing/checkout", { adult: true }, cookie))
					.status,
			);
		statuses.push((await postJson("/api/billing/portal", {}, cookie)).status);
		statuses.push(
			(await postJson("/api/billing/checkout", { adult: true }, cookie)).status,
		);
		expect(statuses).toEqual([200, 200, 200, 200, 404, 429]);
		// One Polar checkout: the later clicks get it again (ticket 101 N4).
		expect(checkouts).toHaveLength(1);
	});
});

describe("security gate fixes, Medium and Low (ticket 48)", () => {
	// M3 first shut typed codes out; the owner opened them again in c915c9c (2026-12-17).
	it("lets a typed discount code into the checkout (M3, reopened)", async () => {
		const { cookie } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		expect(checkouts[0]?.allow_discount_codes).toBe(true);
	});

	it("accepts a rotated secret's signature among the first 5, and tries no more (L1)", async () => {
		const { cookie, accountId } = await signedIn();
		polarState.set(accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		const deliver = async (junk: number) => {
			const { headers, body } = await signedDelivery("subscription.active", {
				customer: { external_id: accountId },
			});
			const good = headers["webhook-signature"];
			headers["webhook-signature"] = [
				...Array.from({ length: junk }, () => "v1,AAAA"),
				good,
			].join(" ");
			return call("/api/billing/webhook/polar", {
				method: "POST",
				headers,
				body,
			});
		};
		expect((await deliver(5)).status).toBe(403);
		expect(await planFor(cookie)).toBe("free");
		expect((await deliver(4)).status).toBe(202);
		expect(await planFor(cookie)).toBe("plus");
	});

	it("knows no provider by a name every object has (L2)", async () => {
		for (const name of ["constructor", "toString", "__proto__"]) {
			const response = await call(`/api/billing/webhook/${name}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			});
			expect(response.status).toBe(404);
		}
	});

	it("gives a trial Plus without counting it as paid (L3)", async () => {
		const { cookie, accountId } = await signedIn();
		polarState.set(accountId, {
			active_subscriptions: [subscription(ANNUAL, { status: "trialing" })],
		});
		await polarWebhook("subscription.active", {
			customer: { external_id: accountId },
		});
		expect(await planFor(cookie)).toBe("plus");
		polarState.set(accountId, { active_subscriptions: [] });
		await polarWebhook("subscription.revoked", {
			customer: { external_id: accountId },
		});
		await postJson("/api/billing/checkout", { adult: true }, cookie, {
			LAUNCH_DISCOUNT_UNTIL: new Date(Date.now() + DAY).toISOString(),
		});
		expect(checkouts[0]?.discount_id).toBe(LAUNCH_DISCOUNT);
	});

	it("answers a too-big delivery with 413, and a signed one that is not JSON with 202 (L4)", async () => {
		const big = await call("/api/billing/webhook/polar", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "x".repeat(300 * 1024),
		});
		expect(big.status).toBe(413);
		const { headers } = await signedDelivery("subscription.active", {});
		// Re-sign a body that is not JSON.
		const id = headers["webhook-id"];
		const timestamp = headers["webhook-timestamp"];
		const body = "not json";
		const hmac = await crypto.subtle.importKey(
			"raw",
			encoder.encode(WEBHOOK_KEY),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const signature = base64(
			await crypto.subtle.sign(
				"HMAC",
				hmac,
				encoder.encode(`${id}.${timestamp}.${body}`),
			),
		);
		const response = await call("/api/billing/webhook/polar", {
			method: "POST",
			headers: { ...headers, "webhook-signature": `v1,${signature}` },
			body,
		});
		expect(response.status).toBe(202);
	});
});

describe("billing retention (ticket 48 security gate)", () => {
	const START = Date.UTC(2027, 1, 1, 9, 0);
	const sweepAt = (ms: number) =>
		worker.scheduled(
			createScheduledController({ scheduledTime: ms, cron: "* * * * *" }),
			env,
		);
	const at = (ms: number) => vi.spyOn(clock, "now").mockReturnValue(ms);
	const stillThere = async (cookie: string) =>
		(await requireSession(
			new Request(`${SITE}/api/plan`, { headers: { cookie } }),
		)) !== null;
	let erased: string[];
	let eraseFails: boolean;
	beforeEach(() => {
		erased = [];
		eraseFails = false;
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				if (eraseFails)
					return HttpResponse.json({ detail: "down" }, { status: 500 });
				erased.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);
	});

	it("keeps an Account whose checkout was opened near day 7, and gives it Plus when the payment lands after (H1)", async () => {
		at(START);
		const { cookie, accountId } = await signedIn();
		at(START + 6 * DAY + 23 * 60 * 60 * 1000);
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		at(START + 7 * DAY + 60 * 60 * 1000);
		await sweepAt(START + 7 * DAY + 60 * 60 * 1000);
		expect(await stillThere(cookie)).toBe(true);

		polarState.set(accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		at(START + 7 * DAY + 2 * 60 * 60 * 1000);
		await polarWebhook(
			"subscription.active",
			{ customer: { external_id: accountId } },
			{ at: START + 7 * DAY + 2 * 60 * 60 * 1000 },
		);
		expect(await planFor(cookie)).toBe("plus");
	});

	it("keeps an Account that paid even when Polar's webhook never arrived (H1)", async () => {
		at(START);
		const { cookie, accountId } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		polarState.set(accountId, {
			active_subscriptions: [subscription(ANNUAL)],
		});
		at(START + 8 * DAY);
		await sweepAt(START + 8 * DAY);
		expect(await stillThere(cookie)).toBe(true);
		expect(await planFor(cookie)).toBe("plus");
		expect(erased).toEqual([]);
	});

	it("erases the Polar customer of an unpaid checkout before the Account goes, and keeps the Account until it can (H2)", async () => {
		at(START);
		const { cookie, accountId } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		polarState.set(accountId, { active_subscriptions: [] });

		at(START + 8 * DAY);
		eraseFails = true;
		await sweepAt(START + 8 * DAY);
		expect(await stillThere(cookie)).toBe(true);

		// The sweep tries a row it could not settle again an hour later (ticket 101 N5).
		eraseFails = false;
		at(START + 8 * DAY + 60 * 60_000);
		await sweepAt(START + 8 * DAY + 60 * 60_000);
		expect(erased).toEqual([accountId]);
		expect(await stillThere(cookie)).toBe(false);
	});

	it("ends Plus 3 days after the paid period if Polar says nothing, and the cron asks Polar first (M1)", async () => {
		at(START);
		const renewing = await signedIn();
		const silent = await signedIn();
		const periodEnd = new Date(START + 30 * DAY).toISOString();
		for (const { accountId } of [renewing, silent]) {
			polarState.set(accountId, {
				active_subscriptions: [
					subscription(MONTHLY, { current_period_end: periodEnd }),
				],
			});
			await polarWebhook(
				"subscription.active",
				{ customer: { external_id: accountId } },
				{ at: START },
			);
		}
		// Renewed in Polar, but the webhook was lost.
		polarState.set(renewing.accountId, {
			active_subscriptions: [
				subscription(MONTHLY, {
					current_period_end: new Date(START + 60 * DAY).toISOString(),
				}),
			],
		});
		// Polar cannot be read for the other one, so only the grace period ends it.
		network.use(
			http.get(`${POLAR}/customers/external/${silent.accountId}/state`, () =>
				HttpResponse.json({ detail: "down" }, { status: 503 }),
			),
		);
		at(START + 30 * DAY + 60_000);
		await sweepAt(START + 30 * DAY + 60_000);

		at(START + 34 * DAY);
		expect(await planFor(renewing.cookie)).toBe("plus");
		expect(await planFor(silent.cookie)).toBe("free");
	});
});

describe("which provider sells Plus (ADR 0002; code review Standards 1)", () => {
	it("checks out with the configured provider, and refuses one with no adapter before any call or record", async () => {
		const { cookie, accountId } = await signedIn();
		const response = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			cookie,
			{ BILLING_PROVIDER: "paddle" },
		);
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "provider_unavailable" });
		expect(checkouts).toHaveLength(0);
		const held = await env.DB.prepare(
			"SELECT 1 FROM billing_customers WHERE account_id = ?1",
		)
			.bind(accountId)
			.first();
		expect(held).toBeNull();
	});
});

describe("the sales gate (ticket 99 security gate)", () => {
	it("refuses checkout until the sale opens, before any Polar call or record", async () => {
		const { cookie, accountId } = await signedIn();
		const response = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			cookie,
			{ CHECKOUT_OPEN: "" },
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "not_on_sale" });
		const held = await env.DB.prepare(
			"SELECT 1 FROM billing_customers WHERE account_id = ?1",
		)
			.bind(accountId)
			.first();
		expect(held).toBeNull();
	});
});

describe("an Account's new email address reaches its provider (ticket 47)", () => {
	let patches: { id: string; body: unknown }[];
	beforeEach(() => {
		patches = [];
		network.use(
			http.patch(
				`${POLAR}/customers/external/:id`,
				async ({ params, request }) => {
					patches.push({ id: String(params.id), body: await request.json() });
					return HttpResponse.json({ id: "cus_1" });
				},
			),
		);
	});

	async function changeEmail(cookie: string, email: string) {
		await postJson("/api/auth/email-code", { email }, cookie);
		const code = mail.at(-1)?.subject.match(/\d{6}/)?.[0];
		return postJson("/api/auth/email-verify", { email, code }, cookie);
	}

	it("updates the Customer of an Account that opened a checkout", async () => {
		const { cookie, accountId } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		const response = await changeEmail(cookie, "moved@example.com");
		expect(response.status).toBe(200);
		expect(patches).toEqual([
			{ id: accountId, body: { email: "moved@example.com" } },
		]);
	});

	it("puts the old address back at the provider when the change is undone (issue 104)", async () => {
		const { cookie, accountId, email } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		await changeEmail(cookie, "taken-over@example.com");
		const token = /email-revert#([\w-]+)/.exec(mail.at(-1)?.text ?? "")?.[1];
		expect((await postJson("/api/auth/email-revert", { token })).status).toBe(
			200,
		);
		expect(patches.at(-1)).toEqual({ id: accountId, body: { email } });
	});

	it("calls no provider for an Account that never opened a checkout", async () => {
		const { cookie } = await signedIn();
		expect((await changeEmail(cookie, "elsewhere@example.com")).status).toBe(
			200,
		);
		expect(patches).toEqual([]);
	});
});

describe("billing sweep follow-ups (ticket 101)", () => {
	const START = Date.UTC(2027, 2, 1, 9, 0);
	const sweepAt = (ms: number, sweepEnv: Env = env) =>
		worker.scheduled(
			createScheduledController({ scheduledTime: ms, cron: "* * * * *" }),
			sweepEnv,
		);
	const at = (ms: number) => vi.spyOn(clock, "now").mockReturnValue(ms);
	const stillThere = async (cookie: string) =>
		(await requireSession(
			new Request(`${SITE}/api/plan`, { headers: { cookie } }),
		)) !== null;
	let erased: string[];
	beforeEach(async () => {
		erased = [];
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				erased.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);
		// D1 lives for the whole file: each sweep here sees only this test's billing rows.
		await env.DB.batch([
			env.DB.prepare("DELETE FROM billing_customers"),
			env.DB.prepare("DELETE FROM billing_entitlements"),
		]);
	});

	it("erases nothing for a customer whose subscription it cannot place, and alerts with only its ID (N2)", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		await clearAlerts();
		at(START);
		const unknown = await signedIn();
		const reshaped = await signedIn();
		for (const { cookie } of [unknown, reshaped])
			await postJson("/api/billing/checkout", { adult: true }, cookie);
		// A product Speeedy does not know, perhaps a Plus product missing from PLANS.
		polarState.set(unknown.accountId, {
			active_subscriptions: [subscription("polar_product_not_in_plans")],
		});
		// A Customer State whose list is not where the adapter looks for it.
		network.use(
			http.get(`${POLAR}/customers/external/${reshaped.accountId}/state`, () =>
				HttpResponse.json({ subscriptions: [] }),
			),
		);

		at(START + 8 * DAY);
		await sweepAt(START + 8 * DAY);
		expect(erased).toEqual([]);
		expect(await stillThere(unknown.cookie)).toBe(true);
		expect(await stillThere(reshaped.cookie)).toBe(true);
		const logged = JSON.stringify(errors.mock.calls);
		expect(logged).toContain("sub_polar_product_not_in_plans");
		expect(logged).not.toContain("example.com");
		const expected = [
			{
				kind: "unplaced",
				provider: "polar",
				ref: "sub_polar_product_not_in_plans",
				account_id: unknown.accountId,
			},
			{
				kind: "unreadable",
				provider: "polar",
				ref: reshaped.accountId,
				account_id: reshaped.accountId,
			},
		];
		expect(await alerts()).toEqual(expected);

		// Kept, and looked at again an hour later: still one alert for each.
		at(START + 8 * DAY + 61 * 60_000);
		await sweepAt(START + 8 * DAY + 61 * 60_000);
		expect(await alerts()).toEqual(expected);
	});

	it("keeps an Account whose reader opens a new checkout while the sweep is erasing the old one (N1)", async () => {
		at(START);
		const { cookie, accountId } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		polarState.set(accountId, { active_subscriptions: [] });
		// The reader comes back between the sweep's read of Polar and its delete.
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, async ({ params }) => {
				erased.push(String(params.id));
				at(START + 8 * DAY + 5_000);
				await postJson("/api/billing/checkout", { adult: true }, cookie);
				return new HttpResponse(null, { status: 204 });
			}),
		);

		at(START + 8 * DAY);
		await sweepAt(START + 8 * DAY);
		expect(erased).toEqual([accountId]);
		expect(checkouts).toHaveLength(2);
		expect(await stillThere(cookie)).toBe(true);
	});

	it("erases no customer at Polar for a reader who opened a new checkout while the sweep read Polar (review Spec (c)1)", async () => {
		at(START);
		const { cookie, accountId } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		// The reader comes back while the sweep is still reading Customer State.
		network.use(
			http.get(
				`${POLAR}/customers/external/${accountId}/state`,
				async () => {
					at(START + 8 * DAY + 5_000);
					await postJson("/api/billing/checkout", { adult: true }, cookie);
					return HttpResponse.json({ active_subscriptions: [] });
				},
				{ once: true },
			),
		);

		at(START + 8 * DAY);
		await sweepAt(START + 8 * DAY);
		expect(checkouts).toHaveLength(2);
		expect(erased).toEqual([]);
		expect(await stillThere(cookie)).toBe(true);
	});

	it("runs auth's sweep even when billing's fails, and still reports the failure (N3)", async () => {
		at(START);
		const unpaid = await signedIn();
		// D1 fails every statement on billing's tables; auth's still work.
		const db = env.DB;
		const failing = {
			...env,
			DB: new Proxy(db, {
				get(target, prop) {
					if (prop === "prepare")
						return (sql: string) => {
							if (
								/^\s*(SELECT|INSERT INTO billing_|UPDATE billing_|DELETE FROM billing_)/.test(
									sql,
								)
							)
								throw new Error("D1 down");
							return target.prepare(sql);
						};
					const value = Reflect.get(target, prop);
					return typeof value === "function" ? value.bind(target) : value;
				},
			}),
		} as Env;

		at(START + 8 * DAY);
		await expect(sweepAt(START + 8 * DAY, failing)).rejects.toThrow("D1 down");
		expect(await stillThere(unpaid.cookie)).toBe(false);
	});

	it("takes a 2xx from Polar that is not JSON as a failed read, and goes on to the next row (N3)", async () => {
		at(START);
		const garbled = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, garbled.cookie);
		at(START + 60_000);
		const next = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, next.cookie);
		polarState.set(next.accountId, { active_subscriptions: [] });
		network.use(
			http.get(
				`${POLAR}/customers/external/${garbled.accountId}/state`,
				() => new HttpResponse("<html>maintenance</html>", { status: 200 }),
			),
		);

		at(START + 8 * DAY);
		await sweepAt(START + 8 * DAY);
		expect(erased).toEqual([next.accountId]);
		expect(await stillThere(garbled.cookie)).toBe(true);
		expect(await stillThere(next.cookie)).toBe(false);
	});

	it("gives up on a Polar call that hangs, and goes on to the next row (N3)", async () => {
		// Polar's timeout, shortened so the test does not wait it out.
		const timeout = AbortSignal.timeout.bind(AbortSignal);
		const timeouts = vi
			.spyOn(AbortSignal, "timeout")
			.mockImplementation(() => timeout(100));
		at(START);
		const hung = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, hung.cookie);
		at(START + 60_000);
		const next = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, next.cookie);
		polarState.set(next.accountId, { active_subscriptions: [] });
		network.use(
			http.get(
				`${POLAR}/customers/external/${hung.accountId}/state`,
				() => new Promise<Response>(() => {}),
			),
		);

		at(START + 8 * DAY);
		await sweepAt(START + 8 * DAY);
		expect(timeouts).toHaveBeenCalled();
		expect(erased).toEqual([next.accountId]);
		expect(await stillThere(hung.cookie)).toBe(true);
	});

	it("gives an Account its open checkout again instead of a new one, until an hour before it expires (N4)", async () => {
		at(START);
		const { cookie } = await signedIn();
		const urls: unknown[] = [];
		for (const minutes of [0, 1, 22 * 60]) {
			at(START + minutes * 60_000);
			const response = await postJson(
				"/api/billing/checkout",
				{ adult: true },
				cookie,
			);
			expect(response.status).toBe(200);
			urls.push(((await response.json()) as { url: unknown }).url);
		}
		expect(urls[1]).toBe(urls[0]);
		expect(checkouts).toHaveLength(1);

		// Polar's checkout expires 24 hours after it opened: within the last hour, a new one.
		at(START + 23 * 60 * 60_000 + 60_000);
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		expect(checkouts).toHaveLength(2);
	});

	it("opens a new checkout when the offer or the Account's email address has changed since (N4)", async () => {
		const inWindow = {
			LAUNCH_DISCOUNT_UNTIL: new Date(Date.now() + DAY).toISOString(),
		};
		const { cookie } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie, {
			LAUNCH_DISCOUNT_UNTIL: "",
		});
		await postJson("/api/billing/checkout", { adult: true }, cookie, inWindow);
		expect(checkouts).toHaveLength(2);
		expect(checkouts[1]?.discount_id).toBe(LAUNCH_DISCOUNT);

		network.use(
			http.patch(`${POLAR}/customers/external/:id`, () =>
				HttpResponse.json({ id: "cus_1" }),
			),
		);
		await postJson(
			"/api/auth/email-code",
			{ email: "moved-before-paying@example.com" },
			cookie,
		);
		const code = mail.at(-1)?.subject.match(/\d{6}/)?.[0];
		const moved = await postJson(
			"/api/auth/email-verify",
			{ email: "moved-before-paying@example.com", code },
			cookie,
		);
		// This browser gets a fresh Sign-in.
		const fresh = (moved.headers.get("set-cookie") ?? "").split(";")[0];
		await postJson("/api/billing/checkout", { adult: true }, fresh, inWindow);
		expect(checkouts).toHaveLength(3);
		expect(checkouts[2]?.customer_email).toBe(
			"moved-before-paying@example.com",
		);
	});

	it("does not keep a checkout opened under the address the Account moved away from while Polar made it (review S-L2)", async () => {
		at(START);
		const { cookie } = await signedIn();
		let fresh = "";
		// The Account moves to another address while Polar is still making the checkout.
		network.use(
			http.post(
				`${POLAR}/checkouts/`,
				async ({ request }) => {
					checkouts.push((await request.json()) as Record<string, unknown>);
					const email = "moved-mid-checkout@example.com";
					await postJson("/api/auth/email-code", { email }, cookie);
					const code = mail.at(-1)?.subject.match(/\d{6}/)?.[0];
					const moved = await postJson(
						"/api/auth/email-verify",
						{ email, code },
						cookie,
					);
					fresh = (moved.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
					return HttpResponse.json({
						url: "https://sandbox.polar.sh/checkout/chk_old_address",
						expires_at: new Date(START + DAY).toISOString(),
					});
				},
				{ once: true },
			),
		);
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		expect(checkouts[0]?.customer_email).not.toBe(
			"moved-mid-checkout@example.com",
		);

		at(START + 60_000);
		const again = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			fresh,
		);
		expect(((await again.json()) as { url: string }).url).not.toBe(
			"https://sandbox.polar.sh/checkout/chk_old_address",
		);
		expect(checkouts).toHaveLength(2);
		expect(checkouts[1]?.customer_email).toBe("moved-mid-checkout@example.com");
	});

	it("opens no new checkout past the flood limit for every Account together, but still gives back an open one (N4)", async () => {
		const opened = await signedIn();
		const first = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			opened.cookie,
		);
		const full = {
			BILLING_GLOBAL_LIMITER: {
				limit: async ({ key }: { key: string }) => ({
					success: key !== "global",
				}),
			},
		};
		const again = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			opened.cookie,
			full,
		);
		expect(again.status).toBe(200);
		expect(await again.json()).toEqual(await first.json());

		const other = await signedIn();
		expect(
			(
				await postJson(
					"/api/billing/checkout",
					{ adult: true },
					other.cookie,
					full,
				)
			).status,
		).toBe(429);
		expect(checkouts).toHaveLength(1);
	});

	it("moves checkouts it cannot settle behind the rest, so they block no one (N5)", async () => {
		at(START);
		const stuck = [];
		for (let i = 0; i < 10; i++) stuck.push(await signedIn());
		// Ten unpaid checkouts Polar cannot be asked about, opened first.
		for (const { accountId } of stuck) {
			await env.DB.prepare(
				`INSERT INTO billing_customers (account_id, provider, checkout_at)
				 VALUES (?1, 'polar', ?2)`,
			)
				.bind(accountId, START)
				.run();
			network.use(
				http.get(`${POLAR}/customers/external/${accountId}/state`, () =>
					HttpResponse.json({ detail: "down" }, { status: 503 }),
				),
			);
		}
		const behind = await signedIn();
		at(START + 60_000);
		expect(
			(await postJson("/api/billing/checkout", { adult: true }, behind.cookie))
				.status,
		).toBe(200);
		polarState.set(behind.accountId, { active_subscriptions: [] });

		at(START + 8 * DAY);
		await sweepAt(START + 8 * DAY);
		at(START + 8 * DAY + 60_000);
		await sweepAt(START + 8 * DAY + 60_000);
		expect(erased).toEqual([behind.accountId]);
		expect(await stillThere(behind.cookie)).toBe(false);
		for (const { cookie } of stuck) expect(await stillThere(cookie)).toBe(true);
	});

	it("moves Plus it cannot re-read behind the rest, so a renewal behind it is still seen (N5)", async () => {
		at(START);
		const periodEnd = START + 30 * DAY;
		const stuck = [];
		for (let i = 0; i < 10; i++) stuck.push(await signedIn());
		const renewed = await signedIn();
		for (const [i, { accountId }] of [...stuck, renewed].entries())
			await env.DB.prepare(
				`INSERT INTO billing_entitlements (account_id, plan, status, period_end,
				   provider, first_active_at, as_of)
				 VALUES (?1, 'plus', 'active', ?2, 'polar', ?3, ?3)`,
			)
				.bind(accountId, periodEnd + i, START)
				.run();
		for (const { accountId } of stuck)
			network.use(
				http.get(`${POLAR}/customers/external/${accountId}/state`, () =>
					HttpResponse.json({ detail: "down" }, { status: 503 }),
				),
			);
		// Renewed in Polar; the webhook was lost.
		polarState.set(renewed.accountId, {
			active_subscriptions: [
				subscription(MONTHLY, {
					current_period_end: new Date(START + 60 * DAY).toISOString(),
				}),
			],
		});

		at(START + 31 * DAY);
		await sweepAt(START + 31 * DAY);
		at(START + 31 * DAY + 60_000);
		await sweepAt(START + 31 * DAY + 60_000);
		at(START + 34 * DAY);
		expect(await planFor(renewed.cookie)).toBe("plus");
	});

	it("alerts the owner, with no address, when someone pays for an Account that is gone (N6)", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		await clearAlerts();
		const gone = crypto.randomUUID();
		polarState.set(gone, {
			active_subscriptions: [subscription(ANNUAL, { id: "sub_orphan" })],
		});
		await polarWebhook("subscription.active", {
			customer: { external_id: gone, email: "orphan@example.com" },
		});
		expect(errors.mock.calls).toEqual([
			[
				"billing: paid subscription has no Account",
				{ provider: "polar", subscription: "sub_orphan" },
			],
		]);
		expect(await alerts()).toEqual([
			{
				kind: "no_account",
				provider: "polar",
				ref: "sub_orphan",
				account_id: null,
			},
		]);
	});
});

describe("the provider's Customer keeps up with the Account's email address (issue 106)", () => {
	const START = Date.UTC(2027, 3, 1, 9, 0);
	const sweepAt = (ms: number) =>
		worker.scheduled(
			createScheduledController({ scheduledTime: ms, cron: "* * * * *" }),
			env,
		);
	const at = (ms: number) => vi.spyOn(clock, "now").mockReturnValue(ms);
	/** The email PATCHes Polar took, in order. */
	let patches: { id: string; email: unknown }[];
	let patchFails: boolean;
	/** Accounts whose checkout Polar has made no Customer for yet. */
	let noCustomer: Set<string>;
	/** Runs while Polar is still taking the next PATCH, before it answers. */
	let whilePolarWorks: (() => Promise<unknown>) | null;
	beforeEach(async () => {
		patches = [];
		patchFails = false;
		noCustomer = new Set();
		whilePolarWorks = null;
		network.use(
			http.patch(
				`${POLAR}/customers/external/:id`,
				async ({ params, request }) => {
					if (patchFails)
						return HttpResponse.json({ detail: "down" }, { status: 503 });
					if (noCustomer.has(String(params.id)))
						return HttpResponse.json({ detail: "Not found" }, { status: 404 });
					const body = (await request.json()) as { email?: unknown };
					const meanwhile = whilePolarWorks;
					whilePolarWorks = null;
					await meanwhile?.();
					patches.push({ id: String(params.id), email: body.email });
					return HttpResponse.json({ id: "cus_1" });
				},
			),
		);
		// D1 lives for the whole file: each sweep here sees only this test's billing rows.
		await env.DB.batch([
			env.DB.prepare("DELETE FROM billing_customers"),
			env.DB.prepare("DELETE FROM billing_entitlements"),
			env.DB.prepare("DELETE FROM billing_email_syncs"),
		]);
	});

	async function changeEmail(cookie: string, email: string) {
		await postJson("/api/auth/email-code", { email }, cookie);
		const code = mail.at(-1)?.subject.match(/\d{6}/)?.[0];
		return postJson("/api/auth/email-verify", { email, code }, cookie);
	}

	it("tries a sync Polar refused again from the sweep, and alerts the owner until it goes through", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		await clearAlerts();
		at(START);
		const { cookie, accountId } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		patchFails = true;
		expect((await changeEmail(cookie, "retry@example.com")).status).toBe(200);
		expect(patches).toEqual([]);
		expect(errors.mock.calls).toEqual([
			[
				"billing: provider did not take an Account's new email address",
				{ provider: "polar", account: accountId },
			],
		]);
		expect(await alerts()).toEqual([
			{
				kind: "email_not_synced",
				provider: "polar",
				ref: accountId,
				account_id: accountId,
			},
		]);

		patchFails = false;
		at(START + 10 * 60_000);
		await sweepAt(START + 10 * 60_000);
		expect(patches).toEqual([{ id: accountId, email: "retry@example.com" }]);
		expect(await alerts()).toEqual([]);

		// Taken: the next sweeps send nothing more.
		at(START + 60 * 60_000);
		await sweepAt(START + 60 * 60_000);
		expect(patches).toHaveLength(1);
	});

	/**
	 * A D1 that takes the first transaction, then fails every billing statement: whatever an
	 * email change writes after its own transaction is lost.
	 */
	function failsAfterTheChange(): { DB: D1Database } {
		const db = env.DB;
		let changed = false;
		return {
			DB: new Proxy(db, {
				get(target, prop) {
					if (prop === "prepare")
						return (sql: string) => {
							if (changed && /billing_/.test(sql)) throw new Error("D1 down");
							return target.prepare(sql);
						};
					if (prop === "batch")
						return async (statements: D1PreparedStatement[]) => {
							const results = await target.batch(statements);
							changed = true;
							return results;
						};
					const value = Reflect.get(target, prop);
					return typeof value === "function" ? value.bind(target) : value;
				},
			}),
		};
	}

	const owedRow = (accountId: string) =>
		env.DB.prepare(
			"SELECT provider FROM billing_email_syncs WHERE account_id = ?1",
		)
			.bind(accountId)
			.all();
	const openCheckoutUrl = async (accountId: string) =>
		(
			await env.DB.prepare(
				"SELECT checkout_url FROM billing_customers WHERE account_id = ?1",
			)
				.bind(accountId)
				.first<{ checkout_url: string | null }>()
		)?.checkout_url;

	it("owes the sync and forgets the open checkout in the change's own transaction (review S-L1)", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		at(START);
		const { cookie, accountId } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		expect(await openCheckoutUrl(accountId)).toBeTruthy();
		const email = "kept@example.com";
		await postJson("/api/auth/email-code", { email }, cookie);
		const code = mail.at(-1)?.subject.match(/\d{6}/)?.[0];
		const moved = await postJson(
			"/api/auth/email-verify",
			{ email, code },
			cookie,
			failsAfterTheChange(),
		);
		expect(moved.status).toBe(200);
		expect(patches).toEqual([]);
		expect((await owedRow(accountId)).results).toEqual([{ provider: "polar" }]);
		expect(await openCheckoutUrl(accountId)).toBeNull();
		// A fixed line, with no address.
		expect(JSON.stringify(errors.mock.calls)).not.toContain("example.com");
		expect(errors).toHaveBeenCalled();

		at(START + 10 * 60_000);
		await sweepAt(START + 10 * 60_000);
		expect(patches).toEqual([{ id: accountId, email }]);
	});

	it("owes the sync and forgets the thief's open checkout in the undo's own transaction (review S-L1)", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		at(START);
		const { cookie, accountId, email } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		const moved = await changeEmail(cookie, "thief2@example.com");
		const revertToken = /email-revert#([\w-]+)/.exec(
			mail.at(-1)?.text ?? "",
		)?.[1];
		// The thief opens a checkout under the address they moved the Account to.
		const thief = (moved.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		at(START + 60_000);
		await postJson("/api/billing/checkout", { adult: true }, thief);
		expect(await openCheckoutUrl(accountId)).toBeTruthy();
		await env.DB.prepare("DELETE FROM billing_email_syncs").run();
		patches = [];

		const undone = await postJson(
			"/api/auth/email-revert",
			{ token: revertToken },
			undefined,
			failsAfterTheChange(),
		);
		expect(undone.status).toBe(200);
		expect((await owedRow(accountId)).results).toEqual([{ provider: "polar" }]);
		expect(await openCheckoutUrl(accountId)).toBeNull();

		at(START + 11 * 60_000);
		await sweepAt(START + 11 * 60_000);
		expect(patches).toEqual([{ id: accountId, email }]);
	});

	it("gives a Customer Polar made after the change the new address", async () => {
		at(START);
		const { cookie, accountId, email } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		// The reader moves before paying: Polar has no Customer to update yet.
		noCustomer.add(accountId);
		expect((await changeEmail(cookie, "paid-later@example.com")).status).toBe(
			200,
		);
		expect(patches).toEqual([]);

		// The checkout opened under the old address is paid, and Polar makes the Customer with it.
		noCustomer.delete(accountId);
		polarState.set(accountId, {
			email,
			active_subscriptions: [subscription(ANNUAL)],
		});
		at(START + 2 * 60_000);
		expect(
			(
				await polarWebhook(
					"subscription.active",
					{ customer: { external_id: accountId, email } },
					{ at: START + 2 * 60_000 },
				)
			).status,
		).toBe(202);

		await sweepAt(START + 3 * 60_000);
		expect(patches).toEqual([
			{ id: accountId, email: "paid-later@example.com" },
		]);
	});

	it("owes nothing, and logs nothing, while Polar has no Customer for the Account", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		at(START);
		const { cookie, accountId } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		noCustomer.add(accountId);
		expect((await changeEmail(cookie, "never-paid@example.com")).status).toBe(
			200,
		);
		// The checkout is never paid: no Customer ever appears, and the sweeps let it be.
		for (const minutes of [10, 20, 30]) await sweepAt(START + minutes * 60_000);
		expect(errors.mock.calls).toEqual([]);
	});

	it("sends the Account's address again when an older one reached Polar last", async () => {
		at(START);
		const { cookie, accountId, email } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		// The owner undoes the move from the old mailbox while Polar is still taking it.
		whilePolarWorks = async () => {
			const token = /email-revert#([\w-]+)/.exec(mail.at(-1)?.text ?? "")?.[1];
			expect((await postJson("/api/auth/email-revert", { token })).status).toBe(
				200,
			);
		};
		expect((await changeEmail(cookie, "thief@example.com")).status).toBe(200);
		expect(patches).toEqual([
			{ id: accountId, email },
			{ id: accountId, email: "thief@example.com" },
		]);

		await sweepAt(START + 60_000);
		expect(patches.at(-1)).toEqual({ id: accountId, email });
	});
});

describe("refunds and lost disputes end Plus (issue 100)", () => {
	/** The subscriptions the Worker asked Polar to revoke, by ID. */
	let revoked: string[];
	/** What Polar says each order is, by order ID. */
	let orders: Map<string, Record<string, unknown>>;

	beforeEach(() => {
		revoked = [];
		orders = new Map();
		network.use(
			// Polar's revoke ends the subscription at once: Customer State stops listing it.
			http.delete(`${POLAR}/subscriptions/:id`, ({ params }) => {
				const id = String(params.id);
				revoked.push(id);
				for (const [account, state] of polarState)
					polarState.set(account, {
						active_subscriptions: state.active_subscriptions.filter(
							(sub) => (sub as { id: string }).id !== id,
						),
					});
				return HttpResponse.json({ id, status: "canceled" });
			}),
			http.get(`${POLAR}/orders/:id`, ({ params }) => {
				const order = orders.get(String(params.id));
				return order
					? HttpResponse.json(order)
					: HttpResponse.json({ detail: "Not found" }, { status: 404 });
			}),
		);
	});

	/** A reader with annual Plus running, as Polar and Speeedy both see it. */
	async function plusReader() {
		const reader = await signedIn();
		polarState.set(reader.accountId, {
			active_subscriptions: [subscription(ANNUAL, { id: "sub_plus" })],
		});
		await polarWebhook("subscription.active", {
			customer: { external_id: reader.accountId },
		});
		expect(await planFor(reader.cookie)).toBe("plus");
		return reader;
	}

	it("revokes the subscription of a fully refunded Plus order, and the Account drops to free", async () => {
		const { cookie, accountId } = await plusReader();
		const response = await polarWebhook("order.refunded", {
			id: "ord_1",
			status: "refunded",
			subscription_id: "sub_plus",
			customer: { external_id: accountId },
		});
		expect(response.status).toBe(202);
		expect(revoked).toEqual(["sub_plus"]);
		expect(await planFor(cookie)).toBe("free");
	});

	it("revokes only for a refunded order of the current period; a lost dispute revokes for any (review S-L6)", async () => {
		const periodStart = Date.UTC(2027, 0, 10);
		const { cookie, accountId } = await plusReader();
		polarState.set(accountId, {
			active_subscriptions: [
				subscription(ANNUAL, {
					id: "sub_plus",
					current_period_start: new Date(periodStart).toISOString(),
				}),
			],
		});
		const refunded = (id: string, createdAt: number) =>
			polarWebhook("order.refunded", {
				id,
				status: "refunded",
				created_at: new Date(createdAt).toISOString(),
				subscription_id: "sub_plus",
				customer: { external_id: accountId },
			});

		// Last year's renewal, refunded as goodwill: the period being used stays paid for.
		expect(
			(await refunded("ord_last_year", periodStart - 365 * DAY)).status,
		).toBe(202);
		expect(revoked).toEqual([]);
		expect(await planFor(cookie)).toBe("plus");

		// A lost dispute on that old order still ends Plus.
		orders.set("ord_last_year", {
			id: "ord_last_year",
			subscription_id: "sub_plus",
		});
		expect(
			(
				await polarWebhook("dispute.updated", {
					id: "dsp_1",
					status: "lost",
					order_id: "ord_last_year",
					customer: { external_id: accountId },
				})
			).status,
		).toBe(202);
		expect(revoked).toEqual(["sub_plus"]);
	});

	it("revokes for a refunded order made at the start of the current period (review S-L6)", async () => {
		const periodStart = Date.UTC(2027, 0, 10);
		const { cookie, accountId } = await plusReader();
		polarState.set(accountId, {
			active_subscriptions: [
				subscription(ANNUAL, {
					id: "sub_plus",
					current_period_start: new Date(periodStart).toISOString(),
				}),
			],
		});
		// The first order can be stamped a moment before the period it pays for.
		const response = await polarWebhook("order.refunded", {
			id: "ord_this_year",
			status: "refunded",
			created_at: new Date(periodStart - 2_000).toISOString(),
			subscription_id: "sub_plus",
			customer: { external_id: accountId },
		});
		expect(response.status).toBe(202);
		expect(revoked).toEqual(["sub_plus"]);
		expect(await planFor(cookie)).toBe("free");
	});

	it("keeps Plus on a partial refund", async () => {
		const { cookie, accountId } = await plusReader();
		const response = await polarWebhook("order.refunded", {
			id: "ord_1",
			status: "partially_refunded",
			subscription_id: "sub_plus",
			customer: { external_id: accountId },
		});
		expect(response.status).toBe(202);
		expect(revoked).toEqual([]);
		expect(await planFor(cookie)).toBe("plus");
	});

	it("revokes nothing for a refunded order of another subscription than the Account's Plus", async () => {
		const { cookie, accountId } = await plusReader();
		polarState.set(accountId, {
			active_subscriptions: [
				subscription(ANNUAL, { id: "sub_plus" }),
				subscription("polar_supporter_product", { id: "sub_supporter" }),
			],
		});
		for (const subscriptionId of ["sub_supporter", null])
			expect(
				(
					await polarWebhook("order.refunded", {
						id: "ord_2",
						status: "refunded",
						subscription_id: subscriptionId,
						customer: { external_id: accountId },
					})
				).status,
			).toBe(202);
		expect(revoked).toEqual([]);
		expect(await planFor(cookie)).toBe("plus");
	});

	it("revokes the subscription of the order behind a lost dispute", async () => {
		const { cookie, accountId } = await plusReader();
		orders.set("ord_7", { id: "ord_7", subscription_id: "sub_plus" });
		const response = await polarWebhook("dispute.updated", {
			id: "dsp_1",
			status: "lost",
			order_id: "ord_7",
			customer: { external_id: accountId },
		});
		expect(response.status).toBe(202);
		expect(revoked).toEqual(["sub_plus"]);
		expect(await planFor(cookie)).toBe("free");
	});

	it("keeps Plus while a dispute is open, won or prevented", async () => {
		const { cookie, accountId } = await plusReader();
		orders.set("ord_7", { id: "ord_7", subscription_id: "sub_plus" });
		for (const [type, status] of [
			["dispute.created", "needs_response"],
			["dispute.updated", "early_warning"],
			["dispute.updated", "under_review"],
			["dispute.updated", "won"],
			["dispute.updated", "prevented"],
		] as const)
			expect(
				(
					await polarWebhook(type, {
						id: "dsp_1",
						status,
						order_id: "ord_7",
						customer: { external_id: accountId },
					})
				).status,
			).toBe(202);
		expect(revoked).toEqual([]);
		expect(await planFor(cookie)).toBe("plus");
	});

	it("answers 202, keeps Plus and alerts the owner when Polar refuses the revoke for good (review S-L3)", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		for (const status of [401, 403]) {
			await clearAlerts();
			errors.mockClear();
			const { cookie, accountId } = await plusReader();
			network.use(
				http.delete(`${POLAR}/subscriptions/:id`, () =>
					HttpResponse.json({ detail: "insufficient_scope" }, { status }),
				),
			);
			const response = await polarWebhook("order.refunded", {
				id: "ord_1",
				status: "refunded",
				subscription_id: "sub_plus",
				customer: { external_id: accountId },
			});
			// A retry cannot get through: the owner revokes by hand.
			expect(response.status).toBe(202);
			expect(await planFor(cookie)).toBe("plus");
			expect(errors.mock.calls).toEqual([
				[
					"billing: could not revoke a refunded or charged-back subscription",
					{ provider: "polar", subscription: "sub_plus", status },
				],
			]);
			expect(await alerts()).toEqual([
				{
					kind: "not_revoked",
					provider: "polar",
					ref: "sub_plus",
					account_id: accountId,
				},
			]);
		}
	});

	it("answers 502 when the revoke may go through on a retry (review S-L3)", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		for (const status of [409, 503]) {
			const { cookie, accountId } = await plusReader();
			network.use(
				http.delete(`${POLAR}/subscriptions/:id`, () =>
					HttpResponse.json({ detail: "SubscriptionLocked" }, { status }),
				),
			);
			const response = await polarWebhook("order.refunded", {
				id: "ord_1",
				status: "refunded",
				subscription_id: "sub_plus",
				customer: { external_id: accountId },
			});
			expect(response.status).toBe(502);
			expect(await planFor(cookie)).toBe("plus");
		}
	});

	it("answers 202 and alerts the owner when Polar will not show a lost dispute's order (review S-L3)", async () => {
		await clearAlerts();
		const { cookie, accountId } = await plusReader();
		network.use(
			http.get(`${POLAR}/orders/:id`, () =>
				HttpResponse.json({ detail: "insufficient_scope" }, { status: 403 }),
			),
		);
		const lost = () =>
			polarWebhook("dispute.updated", {
				id: "dsp_1",
				status: "lost",
				order_id: "ord_7",
				customer: { external_id: accountId },
			});
		expect((await lost()).status).toBe(202);
		expect(revoked).toEqual([]);
		expect(await planFor(cookie)).toBe("plus");
		expect(await alerts()).toEqual([
			{
				kind: "not_revoked",
				provider: "polar",
				ref: "ord_7",
				account_id: accountId,
			},
		]);

		// Polar down: a retry may get through.
		network.use(
			http.get(`${POLAR}/orders/:id`, () =>
				HttpResponse.json({ detail: "down" }, { status: 503 }),
			),
		);
		expect((await lost()).status).toBe(502);
	});

	it("takes a subscription Polar no longer has as already revoked", async () => {
		const { cookie, accountId } = await plusReader();
		network.use(
			http.delete(`${POLAR}/subscriptions/:id`, ({ params }) => {
				polarState.set(accountId, { active_subscriptions: [] });
				revoked.push(String(params.id));
				return HttpResponse.json({ detail: "Not found" }, { status: 404 });
			}),
		);
		const response = await polarWebhook("order.refunded", {
			id: "ord_1",
			status: "refunded",
			subscription_id: "sub_plus",
			customer: { external_id: accountId },
		});
		expect(response.status).toBe(202);
		expect(revoked).toEqual(["sub_plus"]);
		expect(await planFor(cookie)).toBe("free");
	});

	it("ends Plus locally with no alert when Polar answers 403 AlreadyCanceledSubscription (issue 108)", async () => {
		await clearAlerts();
		const { cookie, accountId } = await plusReader();
		network.use(
			http.delete(`${POLAR}/subscriptions/:id`, () =>
				HttpResponse.json(
					{
						error: "AlreadyCanceledSubscription",
						detail: "This subscription is already canceled.",
					},
					{ status: 403 },
				),
			),
		);
		const response = await polarWebhook("order.refunded", {
			id: "ord_1",
			status: "refunded",
			subscription_id: "sub_plus",
			customer: { external_id: accountId },
		});
		expect(response.status).toBe(202);
		expect(await planFor(cookie)).toBe("free");
		expect(await alerts()).toEqual([]);
	});
});

// Last in the file: its Accounts' unpaid checkouts are dated at the shared end moment, after
// the retention tests' clocks, so no sweep above has them in its batch.
describe("the launch offer's end (ticket 136)", () => {
	it("ends the launch discount at the shared end moment: on one second before, off at it and after", async () => {
		const end = Date.parse(LAUNCH_DISCOUNT_UNTIL);
		const offered: unknown[] = [];
		for (const at of [end - 1000, end, end + 1000]) {
			vi.spyOn(clock, "now").mockReturnValue(at);
			const { cookie } = await signedIn();
			await postJson("/api/billing/checkout", { adult: true }, cookie);
			offered.push(checkouts.at(-1)?.discount_id);
			vi.restoreAllMocks();
		}
		expect(offered).toEqual([
			PLANS.plus.prices.polar.annualLaunch.discountId,
			undefined,
			undefined,
		]);
	});
});
