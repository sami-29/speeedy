import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { PLANS, type Provider, TURNSTILE_ACTION } from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { clock, requireSession } from "../src/auth";
import { polarProvider } from "../src/billing/polar";
import { type BillingProvider, ProviderError } from "../src/billing/provider";
import { type StripeEnv, stripeProvider } from "../src/billing/stripe";
import { network } from "./network";
import { acceptAll, POSTHOG_CAPTURE_URL } from "./posthog-capture";

const POLAR = "https://polar.test/v1";
const STRIPE = "https://stripe.test/v1";
const POLAR_WEBHOOK_KEY = "polar-webhook-test-key-0123456789";
const STRIPE_WEBHOOK_SECRET = "whsec_stripe_test_secret_0123456789";

interface FakeSub {
	id: string;
	productId: string;
	periodStart: number;
	periodEnd: number;
	cancelAtPeriodEnd: boolean;
}

interface FakeCustomer {
	customerId: string;
	email: string;
	subscriptions: FakeSub[];
}

type FixtureKind =
	| "started"
	| "renewed"
	| "cancel_scheduled"
	| "ended"
	| "refunded"
	| "refunded_partial"
	| "charged_back"
	| "unrelated";

interface AdapterHarness {
	name: Provider;
	provider: () => BillingProvider;
	plusProductId: string;
	setup: () => void;
	seedCustomer: (
		accountId: string,
		customer: { email: string; subscriptions: FakeSub[] },
	) => void;
	didApplyLaunchDiscount: () => boolean;
	revokedIds: () => string[];
	erasedAccounts: () => string[];
	updatedEmails: () => { accountId: string; email: string }[];
	fixtureWebhook: (
		kind: FixtureKind,
		opts: { accountId: string; subscriptionId?: string },
	) => Promise<Request>;
	badSignatureWebhook: (accountId: string) => Promise<Request>;
	expiredWebhook: (accountId: string) => Promise<Request>;
	oversizedWebhook: () => Promise<Request>;
}

const encoder = new TextEncoder();

async function signPolar(body: string, timestampS: number, id = "msg_1") {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(POLAR_WEBHOOK_KEY),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign(
		"HMAC",
		key,
		encoder.encode(`${id}.${timestampS}.${body}`),
	);
	const sig = btoa(String.fromCharCode(...new Uint8Array(mac)));
	return new Request("https://speeedy.app/api/billing/webhook/polar", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"webhook-id": id,
			"webhook-timestamp": String(timestampS),
			"webhook-signature": `v1,${sig}`,
		},
		body,
	});
}

async function signStripe(
	body: string,
	timestampS: number,
	secret = STRIPE_WEBHOOK_SECRET,
) {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign(
		"HMAC",
		key,
		encoder.encode(`${timestampS}.${body}`),
	);
	const sig = Array.from(new Uint8Array(mac))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
	return new Request("https://speeedy.app/api/billing/webhook/stripe", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"stripe-signature": `t=${timestampS},v1=${sig}`,
		},
		body,
	});
}

function makePolarHarness(): AdapterHarness {
	const customers = new Map<string, FakeCustomer>();
	let lastCheckout: Record<string, unknown> | null = null;
	let revoked: string[] = [];
	let erased: string[] = [];
	let emails: { accountId: string; email: string }[] = [];
	const orderSubs = new Map<string, string>();
	const plusProductId = PLANS.plus.prices.polar.annual.productId;
	const launchDiscountId = PLANS.plus.prices.polar.annualLaunch.discountId;

	return {
		name: "polar",
		provider: () => polarProvider(env),
		plusProductId,
		setup() {
			customers.clear();
			lastCheckout = null;
			revoked = [];
			erased = [];
			emails = [];
			orderSubs.clear();
			network.use(
				http.post(`${POLAR}/checkouts/`, async ({ request }) => {
					lastCheckout = (await request.json()) as Record<string, unknown>;
					return HttpResponse.json({
						id: "chk_polar_1",
						url: "https://sandbox.polar.sh/checkout/chk_polar_1",
						expires_at: new Date(
							clock.now() + 24 * 60 * 60 * 1000,
						).toISOString(),
					});
				}),
				http.post(`${POLAR}/customer-sessions/`, async ({ request }) => {
					const body = (await request.json()) as {
						external_customer_id?: string;
					};
					if (
						!body.external_customer_id ||
						!customers.has(body.external_customer_id)
					)
						return HttpResponse.json({ detail: "Not found" }, { status: 404 });
					return HttpResponse.json({
						customer_portal_url: "https://sandbox.polar.sh/portal/sess_1",
					});
				}),
				http.get(`${POLAR}/customers/external/:id/state`, ({ params }) => {
					const cust = customers.get(String(params.id));
					if (!cust)
						return HttpResponse.json({ detail: "Not found" }, { status: 404 });
					return HttpResponse.json({
						external_id: params.id,
						email: cust.email,
						active_subscriptions: cust.subscriptions.map((sub) => ({
							id: sub.id,
							product_id: sub.productId,
							status: "active",
							current_period_start: new Date(sub.periodStart).toISOString(),
							current_period_end: new Date(sub.periodEnd).toISOString(),
							cancel_at_period_end: sub.cancelAtPeriodEnd,
						})),
					});
				}),
				http.patch(
					`${POLAR}/customers/external/:id`,
					async ({ params, request }) => {
						const accountId = String(params.id);
						const cust = customers.get(accountId);
						if (!cust)
							return HttpResponse.json(
								{ detail: "Not found" },
								{ status: 404 },
							);
						const body = (await request.json()) as { email: string };
						cust.email = body.email;
						emails.push({ accountId, email: body.email });
						return HttpResponse.json({
							external_id: accountId,
							email: body.email,
						});
					},
				),
				http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
					const accountId = String(params.id);
					if (!customers.has(accountId))
						return HttpResponse.json({ detail: "Not found" }, { status: 404 });
					customers.delete(accountId);
					erased.push(accountId);
					return new HttpResponse(null, { status: 204 });
				}),
				http.delete(`${POLAR}/subscriptions/:id`, ({ params }) => {
					const subId = String(params.id);
					revoked.push(subId);
					for (const cust of customers.values()) {
						cust.subscriptions = cust.subscriptions.filter(
							(s) => s.id !== subId,
						);
					}
					return HttpResponse.json({ id: subId, status: "revoked" });
				}),
				http.get(`${POLAR}/orders/:id`, ({ params }) => {
					const subId = orderSubs.get(String(params.id));
					return subId
						? HttpResponse.json({ id: params.id, subscription_id: subId })
						: HttpResponse.json({ detail: "Not found" }, { status: 404 });
				}),
			);
		},
		seedCustomer(accountId, { email, subscriptions }) {
			customers.set(accountId, {
				customerId: `polar_cus_${accountId}`,
				email,
				subscriptions: [...subscriptions],
			});
			for (const s of subscriptions) {
				orderSubs.set("ord_dispute_1", s.id);
			}
		},
		didApplyLaunchDiscount: () =>
			lastCheckout?.discount_id === launchDiscountId,
		revokedIds: () => revoked,
		erasedAccounts: () => erased,
		updatedEmails: () => emails,
		async fixtureWebhook(kind, { accountId, subscriptionId = "sub_1" }) {
			const nowS = Math.floor(clock.now() / 1000);
			const nowIso = new Date(clock.now()).toISOString();
			const customer = { external_id: accountId };
			let payload: Record<string, unknown>;
			switch (kind) {
				case "started":
					payload = {
						type: "subscription.active",
						data: { id: subscriptionId, customer },
					};
					break;
				case "renewed":
					payload = {
						type: "order.paid",
						data: {
							id: "ord_1",
							billing_reason: "subscription_cycle",
							customer,
						},
					};
					break;
				case "cancel_scheduled":
					payload = {
						type: "subscription.canceled",
						data: { id: subscriptionId, cancel_at_period_end: true, customer },
					};
					break;
				case "ended":
					payload = {
						type: "subscription.revoked",
						data: { id: subscriptionId, customer },
					};
					break;
				case "refunded":
					payload = {
						type: "order.refunded",
						data: {
							id: "ord_ref_1",
							status: "refunded",
							subscription_id: subscriptionId,
							created_at: nowIso,
							customer,
						},
					};
					break;
				case "refunded_partial":
					payload = {
						type: "order.refunded",
						data: {
							id: "ord_ref_2",
							status: "partially_refunded",
							subscription_id: subscriptionId,
							created_at: nowIso,
							customer,
						},
					};
					break;
				case "charged_back":
					orderSubs.set("ord_dispute_1", subscriptionId);
					payload = {
						type: "dispute.updated",
						data: {
							id: "dsp_1",
							status: "lost",
							order_id: "ord_dispute_1",
							customer,
						},
					};
					break;
				case "unrelated":
					payload = { type: "product.updated", data: { id: "prod_1" } };
					break;
			}
			return signPolar(JSON.stringify(payload), nowS);
		},
		async badSignatureWebhook(accountId) {
			const req = await signPolar(
				JSON.stringify({
					type: "subscription.active",
					data: { customer: { external_id: accountId } },
				}),
				Math.floor(clock.now() / 1000),
			);
			const headers = new Headers(req.headers);
			headers.set(
				"webhook-signature",
				"v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
			);
			return new Request(req.url, {
				method: "POST",
				headers,
				body: await req.text(),
			});
		},
		async expiredWebhook(accountId) {
			return signPolar(
				JSON.stringify({
					type: "subscription.active",
					data: { customer: { external_id: accountId } },
				}),
				Math.floor(clock.now() / 1000) - 600,
			);
		},
		async oversizedWebhook() {
			return signPolar("x".repeat(300 * 1024), Math.floor(clock.now() / 1000));
		},
	};
}

function makeStripeHarness(): AdapterHarness {
	const customersByAccount = new Map<string, FakeCustomer>();
	const customersById = new Map<
		string,
		{ accountId: string; customer: FakeCustomer }
	>();
	let lastCheckoutParams: URLSearchParams | null = null;
	let revoked: string[] = [];
	let erased: string[] = [];
	let emails: { accountId: string; email: string }[] = [];
	const invoiceSubs = new Map<string, string>();
	const paymentIntentInvoices = new Map<string, string>();
	const chargeCustomers = new Map<
		string,
		{ customer: string; paymentIntent: string }
	>();
	const plusProductId = PLANS.plus.prices.stripe.annual.productId;
	const launchDiscountId = PLANS.plus.prices.stripe.annualLaunch.discountId;

	return {
		name: "stripe",
		provider: () => stripeProvider(env as StripeEnv),
		plusProductId,
		setup() {
			customersByAccount.clear();
			customersById.clear();
			lastCheckoutParams = null;
			revoked = [];
			erased = [];
			emails = [];
			invoiceSubs.clear();
			paymentIntentInvoices.clear();
			chargeCustomers.clear();
			network.use(
				http.get(`${STRIPE}/customers/search`, ({ request }) => {
					const query = new URL(request.url).searchParams.get("query") ?? "";
					const match = /metadata\['account_id'\]:'([^']+)'/.exec(query);
					const accountId = match?.[1];
					const cust = accountId
						? customersByAccount.get(accountId)
						: undefined;
					return HttpResponse.json({
						data: cust
							? [
									{
										id: cust.customerId,
										email: cust.email,
										metadata: { account_id: accountId },
									},
								]
							: [],
					});
				}),
				http.post(`${STRIPE}/customers`, async ({ request }) => {
					const params = new URLSearchParams(
						new TextDecoder().decode(await request.arrayBuffer()),
					);
					const accountId = params.get("metadata[account_id]") ?? "";
					const email = params.get("email") ?? "";
					const customerId = `cus_${accountId}`;
					const cust: FakeCustomer = { customerId, email, subscriptions: [] };
					customersByAccount.set(accountId, cust);
					customersById.set(customerId, { accountId, customer: cust });
					return HttpResponse.json({
						id: customerId,
						email,
						metadata: { account_id: accountId },
					});
				}),
				http.get(`${STRIPE}/customers/:id`, ({ params }) => {
					const found = customersById.get(String(params.id));
					if (!found)
						return HttpResponse.json(
							{ error: { message: "No such customer" } },
							{ status: 404 },
						);
					return HttpResponse.json({
						id: found.customer.customerId,
						email: found.customer.email,
						metadata: { account_id: found.accountId },
					});
				}),
				http.post(`${STRIPE}/customers/:id`, async ({ params, request }) => {
					const found = customersById.get(String(params.id));
					if (!found)
						return HttpResponse.json(
							{ error: { message: "No such customer" } },
							{ status: 404 },
						);
					const form = new URLSearchParams(
						new TextDecoder().decode(await request.arrayBuffer()),
					);
					const email = form.get("email") ?? found.customer.email;
					found.customer.email = email;
					emails.push({ accountId: found.accountId, email });
					return HttpResponse.json({
						id: found.customer.customerId,
						email,
						metadata: { account_id: found.accountId },
					});
				}),
				http.delete(`${STRIPE}/customers/:id`, ({ params }) => {
					const found = customersById.get(String(params.id));
					if (!found)
						return HttpResponse.json(
							{ error: { message: "No such customer" } },
							{ status: 404 },
						);
					customersById.delete(String(params.id));
					customersByAccount.delete(found.accountId);
					erased.push(found.accountId);
					return HttpResponse.json({ id: params.id, deleted: true });
				}),
				http.post(`${STRIPE}/checkout/sessions`, async ({ request }) => {
					lastCheckoutParams = new URLSearchParams(
						new TextDecoder().decode(await request.arrayBuffer()),
					);
					return HttpResponse.json({
						id: "cs_test_1",
						url: "https://checkout.stripe.com/c/pay/cs_test_1",
						expires_at: Math.floor(clock.now() / 1000) + 24 * 60 * 60,
					});
				}),
				http.post(`${STRIPE}/billing_portal/sessions`, async ({ request }) => {
					const form = new URLSearchParams(
						new TextDecoder().decode(await request.arrayBuffer()),
					);
					const customerId = form.get("customer") ?? "";
					if (!customersById.has(customerId))
						return HttpResponse.json(
							{ error: { message: "No such customer" } },
							{ status: 404 },
						);
					return HttpResponse.json({
						id: "bps_test_1",
						url: "https://billing.stripe.com/p/session/bps_test_1",
					});
				}),
				http.get(`${STRIPE}/subscriptions`, ({ request }) => {
					const customerId =
						new URL(request.url).searchParams.get("customer") ?? "";
					const found = customersById.get(customerId);
					const subs = found?.customer.subscriptions ?? [];
					return HttpResponse.json({
						// 2025-03-31.basil: period bounds live on items.data[0], not top-level.
						data: subs.map((s) => ({
							id: s.id,
							status: "active",
							cancel_at_period_end: s.cancelAtPeriodEnd,
							items: {
								data: [
									{
										price: { id: s.productId },
										current_period_start: Math.floor(s.periodStart / 1000),
										current_period_end: Math.floor(s.periodEnd / 1000),
									},
								],
							},
						})),
					});
				}),
				http.delete(`${STRIPE}/subscriptions/:id`, ({ params }) => {
					const subId = String(params.id);
					revoked.push(subId);
					for (const { customer } of customersById.values()) {
						customer.subscriptions = customer.subscriptions.filter(
							(s) => s.id !== subId,
						);
					}
					return HttpResponse.json({ id: subId, status: "canceled" });
				}),
				http.get(`${STRIPE}/invoices/:id`, ({ params }) => {
					const subId = invoiceSubs.get(String(params.id));
					return subId
						? HttpResponse.json({
								id: params.id,
								// 2025-03-31.basil: subscription lives under parent.subscription_details.
								parent: { subscription_details: { subscription: subId } },
							})
						: HttpResponse.json(
								{ error: { message: "Not found" } },
								{ status: 404 },
							);
				}),
				http.get(`${STRIPE}/invoice_payments`, ({ request }) => {
					const pi =
						new URL(request.url).searchParams.get("payment[payment_intent]") ??
						"";
					const invoice = paymentIntentInvoices.get(pi);
					return HttpResponse.json({
						data: invoice ? [{ invoice }] : [],
					});
				}),
				http.get(`${STRIPE}/charges/:id`, ({ params }) => {
					const info = chargeCustomers.get(String(params.id));
					return info
						? HttpResponse.json({
								id: params.id,
								customer: info.customer,
								payment_intent: info.paymentIntent,
							})
						: HttpResponse.json(
								{ error: { message: "Not found" } },
								{ status: 404 },
							);
				}),
			);
		},
		seedCustomer(accountId, { email, subscriptions }) {
			const customerId = `cus_${accountId}`;
			const cust: FakeCustomer = {
				customerId,
				email,
				subscriptions: [...subscriptions],
			};
			customersByAccount.set(accountId, cust);
			customersById.set(customerId, { accountId, customer: cust });
			for (const s of subscriptions) {
				invoiceSubs.set("in_ref_1", s.id);
				invoiceSubs.set("in_dispute_1", s.id);
			}
		},
		didApplyLaunchDiscount: () =>
			lastCheckoutParams?.get("discounts[0][coupon]") === launchDiscountId &&
			lastCheckoutParams?.get("managed_payments[enabled]") === "true",
		revokedIds: () => revoked,
		erasedAccounts: () => erased,
		updatedEmails: () => emails,
		async fixtureWebhook(kind, { accountId, subscriptionId = "sub_1" }) {
			const nowS = Math.floor(clock.now() / 1000);
			const customerId = `cus_${accountId}`;
			let payload: Record<string, unknown>;
			switch (kind) {
				case "started":
					payload = {
						type: "customer.subscription.created",
						data: {
							object: {
								id: subscriptionId,
								customer: customerId,
								status: "active",
								metadata: { account_id: accountId },
							},
						},
					};
					break;
				case "renewed":
					payload = {
						type: "invoice.paid",
						data: {
							object: {
								id: "in_1",
								customer: customerId,
								billing_reason: "subscription_cycle",
								parent: {
									subscription_details: { metadata: { account_id: accountId } },
								},
							},
						},
					};
					break;
				case "cancel_scheduled":
					payload = {
						type: "customer.subscription.updated",
						data: {
							object: {
								id: subscriptionId,
								customer: customerId,
								status: "active",
								cancel_at_period_end: true,
								metadata: { account_id: accountId },
							},
						},
					};
					break;
				case "ended":
					payload = {
						type: "customer.subscription.deleted",
						data: {
							object: {
								id: subscriptionId,
								customer: customerId,
								status: "canceled",
								metadata: { account_id: accountId },
							},
						},
					};
					break;
				case "refunded":
					invoiceSubs.set("in_ref_1", subscriptionId);
					paymentIntentInvoices.set("pi_ref_1", "in_ref_1");
					payload = {
						type: "charge.refunded",
						data: {
							object: {
								id: "ch_ref_1",
								customer: customerId,
								payment_intent: "pi_ref_1",
								refunded: true,
								created: nowS,
							},
						},
					};
					break;
				case "refunded_partial":
					invoiceSubs.set("in_ref_1", subscriptionId);
					paymentIntentInvoices.set("pi_ref_1", "in_ref_1");
					payload = {
						type: "charge.refunded",
						data: {
							object: {
								id: "ch_ref_2",
								customer: customerId,
								payment_intent: "pi_ref_1",
								refunded: false,
								amount_refunded: 500,
								created: nowS,
							},
						},
					};
					break;
				case "charged_back":
					invoiceSubs.set("in_dispute_1", subscriptionId);
					paymentIntentInvoices.set("pi_dispute_1", "in_dispute_1");
					chargeCustomers.set("ch_dispute_1", {
						customer: customerId,
						paymentIntent: "pi_dispute_1",
					});
					// Real Stripe Dispute carries charge + payment_intent, never customer or account metadata.
					payload = {
						type: "charge.dispute.closed",
						data: {
							object: {
								id: "dp_1",
								status: "lost",
								charge: "ch_dispute_1",
								payment_intent: "pi_dispute_1",
							},
						},
					};
					break;
				case "unrelated":
					payload = {
						type: "product.updated",
						data: { object: { id: "prod_1" } },
					};
					break;
			}
			return signStripe(JSON.stringify(payload), nowS);
		},
		async badSignatureWebhook(accountId) {
			return signStripe(
				JSON.stringify({
					type: "customer.subscription.created",
					data: { object: { metadata: { account_id: accountId } } },
				}),
				Math.floor(clock.now() / 1000),
				"whsec_wrong_secret",
			);
		},
		async expiredWebhook(accountId) {
			return signStripe(
				JSON.stringify({
					type: "customer.subscription.created",
					data: { object: { metadata: { account_id: accountId } } },
				}),
				Math.floor(clock.now() / 1000) - 600,
			);
		},
		async oversizedWebhook() {
			return signStripe("x".repeat(300 * 1024), Math.floor(clock.now() / 1000));
		},
	};
}

const ADAPTERS: readonly (() => AdapterHarness)[] = [
	makePolarHarness,
	makeStripeHarness,
];

describe.each(ADAPTERS.map((make) => [make().name, make] as const))(
	"billing contract suite: %s adapter (ticket 49)",
	(_name, makeHarness) => {
		let harness: AdapterHarness;
		const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
		const PERIOD_END = Date.UTC(2027, 11, 9, 12, 0, 0);

		beforeEach(() => {
			vi.spyOn(clock, "now").mockReturnValue(NOW);
			harness = makeHarness();
			harness.setup();
		});
		afterEach(() => vi.restoreAllMocks());

		it("startCheckout opens a hosted checkout with expiry, and applies launchDiscount only when requested", async () => {
			const provider = harness.provider();
			const normal = await provider.startCheckout({
				account: { id: "acc_1", email: "reader@example.com" },
				launchDiscount: false,
				successUrl: "https://speeedy.app/plus?welcome=1",
			});
			expect(normal.url).toMatch(/^https:\/\//);
			expect(normal.expiresAt).toBeGreaterThan(NOW);
			expect(harness.didApplyLaunchDiscount()).toBe(false);

			const launch = await provider.startCheckout({
				account: { id: "acc_1", email: "reader@example.com" },
				launchDiscount: true,
				successUrl: "https://speeedy.app/plus?welcome=1",
			});
			expect(launch.url).toMatch(/^https:\/\//);
			expect(harness.didApplyLaunchDiscount()).toBe(true);
		});

		it("openPortal returns a portal URL for a Customer and throws ProviderError when none exists", async () => {
			const provider = harness.provider();
			await expect(
				provider.openPortal("acc_missing", "https://speeedy.app/plus"),
			).rejects.toBeInstanceOf(ProviderError);

			harness.seedCustomer("acc_1", {
				email: "reader@example.com",
				subscriptions: [],
			});
			const url = await provider.openPortal(
				"acc_1",
				"https://speeedy.app/plus",
			);
			expect(url).toMatch(/^https:\/\//);
		});

		it("readState reports ended for no customer, active for Plus, and unplaced for unknown products", async () => {
			const provider = harness.provider();
			expect(await provider.readState("acc_none")).toEqual({
				plan: "plus",
				status: "ended",
				periodEnd: null,
				cancelAtPeriodEnd: false,
				subscriptionId: null,
				paying: false,
				unplaced: [],
				customerEmail: null,
			});

			harness.seedCustomer("acc_plus", {
				email: "reader@example.com",
				subscriptions: [
					{
						id: "sub_plus",
						productId: harness.plusProductId,
						periodStart: NOW,
						periodEnd: PERIOD_END,
						cancelAtPeriodEnd: false,
					},
				],
			});
			expect(await provider.readState("acc_plus")).toEqual({
				plan: "plus",
				status: "active",
				periodEnd: PERIOD_END,
				cancelAtPeriodEnd: false,
				subscriptionId: "sub_plus",
				paying: true,
				unplaced: [],
				customerEmail: "reader@example.com",
			});

			harness.seedCustomer("acc_unknown", {
				email: "other@example.com",
				subscriptions: [
					{
						id: "sub_mystery",
						productId: "prod_unknown_999",
						periodStart: NOW,
						periodEnd: PERIOD_END,
						cancelAtPeriodEnd: false,
					},
				],
			});
			expect(await provider.readState("acc_unknown")).toEqual({
				plan: "plus",
				status: "ended",
				periodEnd: null,
				cancelAtPeriodEnd: false,
				subscriptionId: null,
				paying: false,
				unplaced: [{ kind: "subscription", id: "sub_mystery" }],
				customerEmail: "other@example.com",
			});
		});

		it("updateCustomerEmail updates the provider record and is a no-op with no Customer", async () => {
			const provider = harness.provider();
			await provider.updateCustomerEmail("acc_missing", "new@example.com");
			expect(harness.updatedEmails()).toEqual([]);

			harness.seedCustomer("acc_1", {
				email: "old@example.com",
				subscriptions: [],
			});
			await provider.updateCustomerEmail("acc_1", "new@example.com");
			expect(harness.updatedEmails()).toEqual([
				{ accountId: "acc_1", email: "new@example.com" },
			]);
		});

		it("eraseCustomer deletes the Customer and is a no-op when already gone", async () => {
			const provider = harness.provider();
			await provider.eraseCustomer("acc_missing");
			expect(harness.erasedAccounts()).toEqual([]);

			harness.seedCustomer("acc_1", {
				email: "reader@example.com",
				subscriptions: [],
			});
			await provider.eraseCustomer("acc_1");
			expect(harness.erasedAccounts()).toEqual(["acc_1"]);
		});

		it("parseWebhook normalizes started, renewed, cancel_scheduled and ended fixtures", async () => {
			const provider = harness.provider();
			harness.seedCustomer("acc_1", {
				email: "reader@example.com",
				subscriptions: [
					{
						id: "sub_1",
						productId: harness.plusProductId,
						periodStart: NOW,
						periodEnd: PERIOD_END,
						cancelAtPeriodEnd: false,
					},
				],
			});

			const started = await provider.parseWebhook(
				await harness.fixtureWebhook("started", { accountId: "acc_1" }),
			);
			expect(started).toMatchObject({
				verified: true,
				event: {
					kind: "started",
					accountId: "acc_1",
					state: { status: "active", paying: true, periodEnd: PERIOD_END },
				},
			});

			const renewed = await provider.parseWebhook(
				await harness.fixtureWebhook("renewed", { accountId: "acc_1" }),
			);
			expect(renewed).toMatchObject({
				verified: true,
				event: {
					kind: "renewed",
					accountId: "acc_1",
					state: { status: "active", paying: true },
				},
			});

			harness.seedCustomer("acc_1", {
				email: "reader@example.com",
				subscriptions: [
					{
						id: "sub_1",
						productId: harness.plusProductId,
						periodStart: NOW,
						periodEnd: PERIOD_END,
						cancelAtPeriodEnd: true,
					},
				],
			});
			const canceling = await provider.parseWebhook(
				await harness.fixtureWebhook("cancel_scheduled", {
					accountId: "acc_1",
				}),
			);
			expect(canceling).toMatchObject({
				verified: true,
				event: {
					kind: "cancel_scheduled",
					accountId: "acc_1",
					state: { status: "active", cancelAtPeriodEnd: true },
				},
			});

			harness.seedCustomer("acc_1", {
				email: "reader@example.com",
				subscriptions: [],
			});
			const ended = await provider.parseWebhook(
				await harness.fixtureWebhook("ended", { accountId: "acc_1" }),
			);
			expect(ended).toMatchObject({
				verified: true,
				event: {
					kind: "ended",
					accountId: "acc_1",
					state: { status: "ended", paying: false },
				},
			});
		});

		it("parseWebhook revokes on full refund and lost dispute, and keeps Plus on partial refund", async () => {
			const provider = harness.provider();
			harness.seedCustomer("acc_1", {
				email: "reader@example.com",
				subscriptions: [
					{
						id: "sub_1",
						productId: harness.plusProductId,
						periodStart: NOW,
						periodEnd: PERIOD_END,
						cancelAtPeriodEnd: false,
					},
				],
			});

			const partial = await provider.parseWebhook(
				await harness.fixtureWebhook("refunded_partial", {
					accountId: "acc_1",
				}),
			);
			expect(partial).toMatchObject({
				verified: true,
				event: { kind: "refunded", state: { status: "active" } },
			});
			expect(harness.revokedIds()).toEqual([]);

			const full = await provider.parseWebhook(
				await harness.fixtureWebhook("refunded", { accountId: "acc_1" }),
			);
			expect(full).toMatchObject({
				verified: true,
				event: { kind: "refunded", state: { status: "ended" } },
			});
			expect(harness.revokedIds()).toEqual(["sub_1"]);

			harness.seedCustomer("acc_2", {
				email: "reader2@example.com",
				subscriptions: [
					{
						id: "sub_2",
						productId: harness.plusProductId,
						periodStart: NOW,
						periodEnd: PERIOD_END,
						cancelAtPeriodEnd: false,
					},
				],
			});
			const dispute = await provider.parseWebhook(
				await harness.fixtureWebhook("charged_back", {
					accountId: "acc_2",
					subscriptionId: "sub_2",
				}),
			);
			expect(dispute).toMatchObject({
				verified: true,
				event: { kind: "charged_back", state: { status: "ended" } },
			});
			expect(harness.revokedIds()).toEqual(["sub_1", "sub_2"]);
		});

		it("parseWebhook rejects bad signatures, expired timestamps and oversized bodies, and ignores unrelated events", async () => {
			const provider = harness.provider();
			expect(
				await provider.parseWebhook(await harness.badSignatureWebhook("acc_1")),
			).toEqual({ verified: false });
			expect(
				await provider.parseWebhook(await harness.expiredWebhook("acc_1")),
			).toEqual({ verified: false });
			expect(
				await provider.parseWebhook(await harness.oversizedWebhook()),
			).toEqual({ verified: false, tooLarge: true });
			expect(
				await provider.parseWebhook(
					await harness.fixtureWebhook("unrelated", { accountId: "acc_1" }),
				),
			).toEqual({ verified: true, event: null });
		});
	},
);

describe("forced switch from Polar to Stripe (ticket 49)", () => {
	const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
	const PERIOD_END = Date.UTC(2027, 11, 9, 12, 0, 0);
	const SITE = "https://speeedy.app";

	let polar: AdapterHarness;
	let stripe: AdapterHarness;
	let mail: { subject?: string; text?: string }[];
	let ipCounter = 0;

	const fakeEmail = {
		async send(message: { subject?: string; text?: string }) {
			mail.push(message);
			return { messageId: `m${mail.length}` };
		},
	};

	async function dispatch(
		request: Request,
		bindings?: Record<string, unknown>,
	) {
		const ctx = createExecutionContext();
		const res = await worker.fetch(
			request as Parameters<typeof worker.fetch>[0],
			{ ...env, EMAIL: fakeEmail, ...bindings } as Env,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		return res;
	}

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
		return dispatch(
			new Request(`${SITE}${path}`, { ...rest, headers }),
			bindings,
		);
	}

	async function signIn(email: string) {
		await call("/api/auth/code", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email, turnstile: "ok" }),
		});
		const code = mail.at(-1)?.subject?.match(/\d{6}/)?.[0] ?? "";
		const res = await call("/api/auth/verify", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email, code, surface: "web", adult: true }),
		});
		const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
		const session = await requireSession(
			new Request(`${SITE}/api/plan`, { headers: { cookie } }),
		);
		if (!session) throw new Error("sign-in failed");
		return { cookie, accountId: session.account.id };
	}

	async function planFor(cookie: string, bindings?: Record<string, unknown>) {
		const res = await call("/api/plan", { cookie, bindings });
		return ((await res.json()) as { plan: string }).plan;
	}

	beforeEach(() => {
		mail = [];
		vi.spyOn(clock, "now").mockReturnValue(NOW);
		polar = makePolarHarness();
		stripe = makeStripeHarness();
		polar.setup();
		stripe.setup();
		network.use(
			http.post(POSTHOG_CAPTURE_URL, acceptAll),
			http.post(
				"https://challenges.cloudflare.com/turnstile/v0/siteverify",
				() =>
					HttpResponse.json({
						success: true,
						hostname: "speeedy.app",
						action: TURNSTILE_ACTION,
					}),
			),
		);
	});
	afterEach(() => vi.restoreAllMocks());

	it("keeps Stripe switched off by default in env (wrangler.jsonc)", () => {
		expect(env.BILLING_PROVIDER).toBe("polar");
	});

	it("routes new checkouts to Stripe after switching BILLING_PROVIDER while Polar subscribers keep Plus and Polar portal until refunded", async () => {
		// 1. Reader A buys Plus while Polar is live.
		const a = await signIn("polar-sub@example.com");
		const aCheckout = await call("/api/billing/checkout", {
			method: "POST",
			cookie: a.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ adult: true }),
			bindings: { BILLING_PROVIDER: "polar" },
		});
		expect(aCheckout.status).toBe(200);
		expect(((await aCheckout.json()) as { url: string }).url).toContain(
			"polar.sh",
		);

		polar.seedCustomer(a.accountId, {
			email: "polar-sub@example.com",
			subscriptions: [
				{
					id: "sub_polar_a",
					productId: polar.plusProductId,
					periodStart: NOW,
					periodEnd: PERIOD_END,
					cancelAtPeriodEnd: false,
				},
			],
		});
		const aActive = await dispatch(
			await polar.fixtureWebhook("started", {
				accountId: a.accountId,
				subscriptionId: "sub_polar_a",
			}),
		);
		expect(aActive.status).toBe(202);
		expect(await planFor(a.cookie)).toBe("plus");

		// 2. Switch one config value: BILLING_PROVIDER = "stripe".
		const switched = { BILLING_PROVIDER: "stripe" };

		// New reader B checks out on Stripe and activates Plus via Stripe webhook.
		const b = await signIn("stripe-sub@example.com");
		const bCheckout = await call("/api/billing/checkout", {
			method: "POST",
			cookie: b.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ adult: true }),
			bindings: switched,
		});
		expect(bCheckout.status).toBe(200);
		expect(((await bCheckout.json()) as { url: string }).url).toContain(
			"checkout.stripe.com",
		);

		stripe.seedCustomer(b.accountId, {
			email: "stripe-sub@example.com",
			subscriptions: [
				{
					id: "sub_stripe_b",
					productId: stripe.plusProductId,
					periodStart: NOW,
					periodEnd: PERIOD_END,
					cancelAtPeriodEnd: false,
				},
			],
		});
		const bActive = await dispatch(
			await stripe.fixtureWebhook("started", {
				accountId: b.accountId,
				subscriptionId: "sub_stripe_b",
			}),
			switched,
		);
		expect(bActive.status).toBe(202);
		expect(await planFor(b.cookie, switched)).toBe("plus");

		// 3. Existing Polar subscriber A still has Plus and still opens Polar's portal.
		expect(await planFor(a.cookie, switched)).toBe("plus");
		const aPortal = await call("/api/billing/portal", {
			method: "POST",
			cookie: a.cookie,
			headers: { "content-type": "application/json" },
			bindings: switched,
		});
		expect(aPortal.status).toBe(200);
		expect(((await aPortal.json()) as { url: string }).url).toContain(
			"polar.sh/portal",
		);

		// 4. Unless refunded: Polar's full-refund webhook still ends A's Plus after the switch.
		const aRefund = await dispatch(
			await polar.fixtureWebhook("refunded", {
				accountId: a.accountId,
				subscriptionId: "sub_polar_a",
			}),
			switched,
		);
		expect(aRefund.status).toBe(202);
		expect(await planFor(a.cookie, switched)).toBe("free");
	});

	it("fails closed on Stripe webhooks when STRIPE_WEBHOOK_SECRET is unset", async () => {
		const req = await stripe.fixtureWebhook("started", { accountId: "acc_1" });
		const res = await dispatch(req, { STRIPE_WEBHOOK_SECRET: "" });
		expect(res.status).toBe(403);
	});

	it("prevents cross-provider webhooks from overwriting an active entitlement or hijacking portal routing (security gate)", async () => {
		// Subscriber A has an active Polar subscription.
		const a = await signIn("cross-polar@example.com");
		polar.seedCustomer(a.accountId, {
			email: "cross-polar@example.com",
			subscriptions: [
				{
					id: "sub_polar_a",
					productId: polar.plusProductId,
					periodStart: NOW,
					periodEnd: PERIOD_END,
					cancelAtPeriodEnd: false,
				},
			],
		});
		expect(
			(
				await dispatch(
					await polar.fixtureWebhook("started", {
						accountId: a.accountId,
						subscriptionId: "sub_polar_a",
					}),
				)
			).status,
		).toBe(202);
		expect(await planFor(a.cookie)).toBe("plus");

		// A verified Stripe ended webhook arrives for the same Account at a newer timestamp:
		// it must NOT terminate Polar's Plus or switch portal routing to Stripe.
		vi.spyOn(clock, "now").mockReturnValue(NOW + 10_000);
		stripe.seedCustomer(a.accountId, {
			email: "cross-polar@example.com",
			subscriptions: [],
		});
		expect(
			(
				await dispatch(
					await stripe.fixtureWebhook("ended", {
						accountId: a.accountId,
						subscriptionId: "sub_stripe_old",
					}),
					{ BILLING_PROVIDER: "stripe" },
				)
			).status,
		).toBe(202);
		expect(await planFor(a.cookie, { BILLING_PROVIDER: "stripe" })).toBe(
			"plus",
		);
		const portal = await call("/api/billing/portal", {
			method: "POST",
			cookie: a.cookie,
			headers: { "content-type": "application/json" },
			bindings: { BILLING_PROVIDER: "stripe" },
		});
		expect(portal.status).toBe(200);
		expect(((await portal.json()) as { url: string }).url).toContain(
			"polar.sh/portal",
		);
	});

	it("rejects duplicate t= parameters in Stripe-Signature and handles 400 already-canceled + duplicate customer erasure (security gate)", async () => {
		const provider = stripe.provider();
		const nowS = Math.floor(NOW / 1000);
		const req = await signStripe(
			JSON.stringify({ type: "product.updated", data: { object: {} } }),
			nowS,
		);
		const origSig = req.headers.get("stripe-signature") ?? "";
		const dupHeaders = new Headers(req.headers);
		dupHeaders.set("stripe-signature", `t=${nowS},${origSig}`);
		expect(
			await provider.parseWebhook(
				new Request(req.url, {
					method: "POST",
					headers: dupHeaders,
					body: await req.text(),
				}),
			),
		).toEqual({ verified: false });

		// Duplicate customers returned by Search are all deleted by eraseCustomer.
		const deletedIds: string[] = [];
		network.use(
			http.get(`${STRIPE}/customers/search`, () =>
				HttpResponse.json({
					data: [
						{ id: "cus_dup_1", email: "a@example.com" },
						{ id: "cus_dup_2", email: "a@example.com" },
					],
				}),
			),
			http.delete(`${STRIPE}/customers/:id`, ({ params }) => {
				deletedIds.push(String(params.id));
				return HttpResponse.json({ id: params.id, deleted: true });
			}),
		);
		await provider.eraseCustomer("acc_dup");
		expect(deletedIds).toEqual(["cus_dup_1", "cus_dup_2"]);

		// 400 already-canceled race on DELETE /subscriptions/:id ends Plus cleanly.
		stripe.setup();
		stripe.seedCustomer("acc_race", {
			email: "race@example.com",
			subscriptions: [
				{
					id: "sub_race",
					productId: stripe.plusProductId,
					periodStart: NOW,
					periodEnd: PERIOD_END,
					cancelAtPeriodEnd: false,
				},
			],
		});
		network.use(
			http.delete(`${STRIPE}/subscriptions/:id`, () =>
				HttpResponse.json(
					{
						error: {
							type: "invalid_request_error",
							message: "This subscription is already canceled.",
						},
					},
					{ status: 400 },
				),
			),
		);
		const res = await provider.parseWebhook(
			await stripe.fixtureWebhook("refunded", {
				accountId: "acc_race",
				subscriptionId: "sub_race",
			}),
		);
		expect(res).toMatchObject({
			verified: true,
			event: { kind: "refunded", state: { status: "ended" } },
		});
	});

	it("keeps Plus when a Stripe trial converts between subscription reads", async () => {
		stripe.seedCustomer("acc_converting", {
			email: "converting@example.test",
			subscriptions: [],
		});
		let reads = 0;
		network.use(
			http.get(`${STRIPE}/subscriptions`, ({ request }) => {
				const filter = new URL(request.url).searchParams.get("status");
				const status = reads++ === 0 ? "trialing" : "active";
				const subscription = {
					id: "sub_converting",
					status,
					cancel_at_period_end: false,
					items: {
						data: [
							{
								price: { id: stripe.plusProductId },
								current_period_start: Math.floor(NOW / 1000),
								current_period_end: Math.floor(PERIOD_END / 1000),
							},
						],
					},
				};
				return HttpResponse.json({
					data:
						!filter || filter === "all" || filter === status
							? [subscription]
							: [],
				});
			}),
		);
		const state = await stripe.provider().readState("acc_converting");
		expect(state.status).toBe("active");
		expect(state.paying).toBe(true);
	});

	it("reads both active and trialing Stripe subscriptions so an active non-Plus one cannot hide a trialing Plus one", async () => {
		stripe.setup();
		stripe.seedCustomer("acc_mixed", {
			email: "mixed@example.com",
			subscriptions: [],
		});
		const statusQueries: string[] = [];
		network.use(
			http.get(`${STRIPE}/subscriptions`, ({ request }) => {
				const status = new URL(request.url).searchParams.get("status") ?? "";
				statusQueries.push(status);
				if (status === "active") {
					return HttpResponse.json({
						data: [
							{
								id: "sub_other_active",
								status: "active",
								cancel_at_period_end: false,
								items: {
									data: [
										{
											price: { id: "price_other_product" },
											current_period_start: Math.floor(NOW / 1000),
											current_period_end: Math.floor(PERIOD_END / 1000),
										},
									],
								},
							},
						],
					});
				}
				if (status === "trialing") {
					return HttpResponse.json({
						data: [
							{
								id: "sub_plus_trial",
								status: "trialing",
								cancel_at_period_end: false,
								items: {
									data: [
										{
											price: { id: stripe.plusProductId },
											current_period_start: Math.floor(NOW / 1000),
											current_period_end: Math.floor(PERIOD_END / 1000),
										},
									],
								},
							},
						],
					});
				}
				return HttpResponse.json({ data: [] });
			}),
		);
		const provider = stripe.provider();
		const mixed = await provider.readState("acc_mixed");
		expect(statusQueries).toEqual(["trialing", "active"]);
		expect(mixed).toEqual({
			plan: "plus",
			status: "active",
			periodEnd: PERIOD_END,
			cancelAtPeriodEnd: false,
			subscriptionId: "sub_plus_trial",
			paying: false,
			unplaced: [{ kind: "subscription", id: "sub_other_active" }],
			customerEmail: "mixed@example.com",
		});
	});
});
