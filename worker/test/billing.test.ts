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
import { polarProvider } from "../src/billing/polar";
import { network } from "./network";

const POLAR = "https://polar.test/v1";
const SITE = "https://speeedy.app";
// The vitest binding's webhook secret: Standard Webhooks, "whsec_" then the base64 key.
const WEBHOOK_KEY = "polar-webhook-test-key-0123456789";

// Placeholder product IDs from PLANS, as Polar would report them.
const ANNUAL = "polar_plus_annual_placeholder";
const MONTHLY = "polar_plus_monthly_placeholder";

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
let polarState: Map<string, { active_subscriptions: unknown[] }>;
/** The bodies of the checkout sessions the Worker asked Polar for. */
let checkouts: Record<string, unknown>[];
/** Server events sent to PostHog. */
let events: { event: string; properties: Record<string, unknown> }[];

beforeEach(() => {
	mail = [];
	polarState = new Map();
	checkouts = [];
	events = [];
	network.use(
		http.post("https://posthog.test/batch/", async ({ request }) => {
			// posthog-node gzips its requests.
			const gzipped = request.headers.get("content-encoding") === "gzip";
			const text = await new Response(
				gzipped && request.body
					? request.body.pipeThrough(new DecompressionStream("gzip"))
					: request.body,
			).text();
			events.push(...(JSON.parse(text) as { batch: typeof events }).batch);
			return HttpResponse.json({ status: 1 });
		}),
		http.post(`${POLAR}/checkouts/`, async ({ request }) => {
			checkouts.push((await request.json()) as Record<string, unknown>);
			return HttpResponse.json({
				id: "chk_1",
				url: "https://sandbox.polar.sh/checkout/chk_1",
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
	const LAUNCH = "polar_plus_annual_launch_placeholder";
	const inWindow = {
		LAUNCH_DISCOUNT_UNTIL: new Date(Date.now() + DAY).toISOString(),
	};

	it("opens Polar's hosted checkout for the signed-in Account, annual first, then monthly", async () => {
		const { cookie, accountId } = await signedIn();
		const response = await postJson(
			"/api/billing/checkout",
			{ adult: true },
			cookie,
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
		// A subscriber from after a switch to Stripe, which has no adapter yet.
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, as_of)
			 VALUES (?1, 'plus', 'active', 'stripe', ?2)`,
		)
			.bind(accountId, Date.now())
			.run();
		const response = await postJson("/api/billing/portal", {}, cookie);
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "provider_unavailable" });
		expect(sessions).toHaveLength(0);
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
		expect(checkouts).toHaveLength(4);
	});
});

describe("security gate fixes, Medium and Low (ticket 48)", () => {
	it("lets no typed discount code into the checkout (M3)", async () => {
		const { cookie } = await signedIn();
		await postJson("/api/billing/checkout", { adult: true }, cookie);
		expect(checkouts[0]?.allow_discount_codes).toBe(false);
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
		expect(checkouts[0]?.discount_id).toBe(
			"polar_plus_annual_launch_placeholder",
		);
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

		eraseFails = false;
		at(START + 8 * DAY + 60_000);
		await sweepAt(START + 8 * DAY + 60_000);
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
			{ BILLING_PROVIDER: "stripe" },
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
