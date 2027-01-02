import { PLANS } from "@speeedy/contracts";
import { clock } from "../auth";
import { readCapped } from "../body";
import {
	type BillingEventKind,
	type BillingProvider,
	NotRevoked,
	type ParsedWebhook,
	ProviderError,
	type SubscriptionState,
	type Unplaced,
} from "./provider";

export type StripeEnv = Env & {
	STRIPE_API_HOST?: string;
	STRIPE_SECRET_KEY?: string;
	STRIPE_WEBHOOK_SECRET?: string;
};

// Stripe API version pinned to a release that supports Managed Payments.
// Under 2025-03-31.basil:
// - subscription period bounds live on `subscription.items.data[i].current_period_{start,end}`
// - invoice subscription lives on `invoice.parent.subscription_details.subscription`
// - charges link to invoices via `payment_intent` + `/v1/invoice_payments` (not `charge.invoice`)
const API_VERSION = "2025-03-31.basil";
// Stripe-Signature: a delivery older or newer than this is refused as a replay.
const TOLERANCE_S = 5 * 60;
// Signatures tried per delivery: a rotation sends two, so a long list is only an attack.
const MAX_SIGNATURES = 5;
const MAX_SIGNATURE_HEADER_LEN = 1024;
const MAX_WEBHOOK_BYTES = 256 * 1024;
// Same slack as Polar: an order stamped just before its period opened still pays for it.
const PERIOD_START_SLACK_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;
const SAFE_ACCOUNT_ID = /^[A-Za-z0-9_-]+$/;

const prices = PLANS.plus.prices.stripe;
const PLUS_PRICES = new Set<string>([
	prices.annual.productId,
	prices.monthly.productId,
]);

const encoder = new TextEncoder();

interface StripeCustomer {
	id: string;
	email: string | null;
	metadata?: Record<string, unknown>;
}

interface StripeSubscriptionItem {
	price?: unknown;
	current_period_start?: unknown;
	current_period_end?: unknown;
}

interface StripeSubscription {
	id?: unknown;
	status?: unknown;
	current_period_start?: unknown;
	current_period_end?: unknown;
	cancel_at_period_end?: unknown;
	items?: unknown;
}

interface CustomerRead {
	listed: StripeSubscription[] | null;
	email: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

function fromHex(hex: string): Uint8Array | null {
	if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex))
		return null;
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

/** Stripe returns 400 when DELETE /subscriptions/:id races with an earlier cancellation. */
async function alreadyCanceled(response: Response): Promise<boolean> {
	if (response.status !== 400) return false;
	try {
		const body: unknown = await response.json();
		if (!isRecord(body) || !isRecord(body.error)) return false;
		const code = body.error.code;
		const msg =
			typeof body.error.message === "string" ? body.error.message : "";
		return code === "resource_missing" || /already\s+cancel/i.test(msg);
	} catch {
		return false;
	}
}

/** Which lifecycle step a Stripe event is, or null for one Speeedy does not track. */
function kindOf(
	type: string,
	obj: Record<string, unknown>,
): BillingEventKind | null {
	switch (type) {
		case "customer.subscription.created":
			return "started";
		case "customer.subscription.updated":
			if (obj.cancel_at_period_end === true && obj.status === "active")
				return "cancel_scheduled";
			if (obj.status === "canceled" || obj.status === "unpaid") return "ended";
			return "changed";
		case "customer.subscription.deleted":
			return "ended";
		case "invoice.paid":
			return obj.billing_reason === "subscription_cycle"
				? "renewed"
				: "changed";
		case "charge.refunded":
			return "refunded";
		case "charge.dispute.closed":
			return obj.status === "lost" ? "charged_back" : null;
		default:
			return null;
	}
}

function accountIdFromObject(obj: Record<string, unknown>): string | null {
	if (isRecord(obj.metadata) && typeof obj.metadata.account_id === "string")
		return obj.metadata.account_id;
	// Basil invoice shape: `invoice.parent.subscription_details.metadata.account_id`.
	if (
		isRecord(obj.parent) &&
		isRecord(obj.parent.subscription_details) &&
		isRecord(obj.parent.subscription_details.metadata) &&
		typeof obj.parent.subscription_details.metadata.account_id === "string"
	)
		return obj.parent.subscription_details.metadata.account_id;
	// Fallback for pre-Basil invoice payloads.
	if (
		isRecord(obj.subscription_details) &&
		isRecord(obj.subscription_details.metadata) &&
		typeof obj.subscription_details.metadata.account_id === "string"
	)
		return obj.subscription_details.metadata.account_id;
	return null;
}

function itemsOf(sub: StripeSubscription): StripeSubscriptionItem[] {
	if (!isRecord(sub?.items) || !Array.isArray(sub.items.data)) return [];
	return sub.items.data.filter(isRecord) as StripeSubscriptionItem[];
}

function plusItemOf(sub: StripeSubscription): StripeSubscriptionItem | null {
	for (const item of itemsOf(sub)) {
		if (
			isRecord(item.price) &&
			typeof item.price.id === "string" &&
			PLUS_PRICES.has(item.price.id)
		)
			return item;
	}
	return null;
}

function periodBoundMs(
	sub: StripeSubscription,
	item: StripeSubscriptionItem | null,
	field: "current_period_start" | "current_period_end",
): number | null {
	// Under 2025-03-31.basil, period bounds live on the subscription item.
	const raw = item?.[field] ?? sub[field];
	return typeof raw === "number" && Number.isFinite(raw) ? raw * 1000 : null;
}

function toCustomer(raw: unknown): StripeCustomer | null {
	if (!isRecord(raw) || typeof raw.id !== "string" || raw.deleted === true)
		return null;
	return {
		id: raw.id,
		email: typeof raw.email === "string" ? raw.email : null,
		metadata: isRecord(raw.metadata) ? raw.metadata : undefined,
	};
}

/**
 * Stripe Managed Payments adapter (ADR 0002, ticket 49). Built and tested against the shared
 * billing contract suite, and kept switched off in production behind `BILLING_PROVIDER`.
 * Customers are keyed by `metadata['account_id']`.
 */
export function stripeProvider(env: StripeEnv): BillingProvider {
	const base = `${(env.STRIPE_API_HOST || "https://api.stripe.com").replace(/\/$/, "")}/v1`;

	async function api(
		method: string,
		path: string,
		form?: Record<string, string>,
		extraHeaders?: Record<string, string>,
	): Promise<Response> {
		if (!env.STRIPE_SECRET_KEY)
			throw new ProviderError("stripe: missing secret key");
		const headers: Record<string, string> = {
			authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
			"stripe-version": API_VERSION,
			...extraHeaders,
		};
		let body: string | undefined;
		if (form) {
			headers["content-type"] = "application/x-www-form-urlencoded";
			body = new URLSearchParams(form).toString();
		}
		try {
			return await fetch(`${base}${path}`, {
				method,
				headers,
				body,
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
		} catch {
			throw new ProviderError(`stripe ${method} ${path}: network`);
		}
	}

	async function ok<T>(response: Response, label: string): Promise<T> {
		if (!response.ok)
			throw new ProviderError(`stripe ${label}: ${response.status}`);
		try {
			return (await response.json()) as T;
		} catch {
			throw new ProviderError(`stripe ${label}: invalid json`);
		}
	}

	/** All live Stripe Customers for this Account (handles Search duplicates cleanly). */
	async function findCustomers(accountId: string): Promise<StripeCustomer[]> {
		if (!SAFE_ACCOUNT_ID.test(accountId)) return [];
		const query = `metadata['account_id']:'${accountId}'`;
		const res = await ok<{ data?: unknown; has_more?: boolean }>(
			await api("GET", `/customers/search?query=${encodeURIComponent(query)}`),
			"customer search",
		);
		if (!Array.isArray(res?.data) || res.has_more)
			throw new ProviderError("stripe customer search: incomplete data");
		return res.data.map((raw) => {
			const customer = toCustomer(raw);
			if (!customer)
				throw new ProviderError("stripe customer search: invalid customer");
			return customer;
		});
	}

	async function getCustomer(
		customerId: string,
	): Promise<StripeCustomer | null> {
		const response = await api(
			"GET",
			`/customers/${encodeURIComponent(customerId)}`,
		);
		if (response.status === 404) return null;
		return toCustomer(await ok<unknown>(response, "customer"));
	}

	async function findOrCreateCustomer(
		accountId: string,
		email: string,
	): Promise<string> {
		const existing = await findCustomers(accountId);
		if (existing[0]) return existing[0].id;
		const created = await ok<{ id?: unknown }>(
			await api(
				"POST",
				"/customers",
				{
					email,
					"metadata[account_id]": accountId,
				},
				{ "idempotency-key": `customer-${accountId}` },
			),
			"customer create",
		);
		if (typeof created.id !== "string")
			throw new ProviderError("stripe customer create: no id");
		return created.id;
	}

	async function subscriptionsOfCustomer(
		customerId: string,
	): Promise<StripeSubscription[] | null> {
		// Stripe lists active and trialing subscriptions separately. Read trialing first,
		// then active, so a trial converting between reads cannot vanish, and prefer the
		// active copy when the same subscription appears in both.
		const all: StripeSubscription[] = [];
		const byId = new Map<string, number>();
		for (const status of ["trialing", "active"]) {
			const subs = await ok<{ data?: unknown; has_more?: boolean }>(
				await api(
					"GET",
					`/subscriptions?customer=${encodeURIComponent(customerId)}&status=${status}`,
				),
				"subscriptions",
			);
			if (!Array.isArray(subs?.data) || subs.has_more) return null;
			for (const sub of subs.data as StripeSubscription[]) {
				if (isRecord(sub) && typeof sub.id === "string" && sub.id) {
					const existing = byId.get(sub.id);
					if (existing !== undefined) {
						all[existing] = sub;
						continue;
					}
					byId.set(sub.id, all.length);
				}
				all.push(sub);
			}
		}
		return all;
	}

	/**
	 * Reads subscriptions directly from `directCustomerId` when a webhook already names it
	 * (avoiding Stripe Search's eventual-consistency lag), falling back to `findCustomers`.
	 */
	async function listedFor(
		accountId: string,
		directCustomerId?: string | null,
	): Promise<CustomerRead> {
		let customers: StripeCustomer[];
		if (directCustomerId) {
			const direct = await getCustomer(directCustomerId);
			customers = direct ? [direct] : await findCustomers(accountId);
		} else {
			customers = await findCustomers(accountId);
		}
		if (customers.length === 0) return { listed: [], email: null };
		const all: StripeSubscription[] = [];
		for (const cust of customers) {
			const subs = await subscriptionsOfCustomer(cust.id);
			if (subs === null) return { listed: null, email: customers[0].email };
			all.push(...subs);
		}
		return { listed: all, email: customers[0].email };
	}

	function stateFrom({ listed, email }: CustomerRead): SubscriptionState {
		const ended = (unplaced: Unplaced[]): SubscriptionState => ({
			plan: "plus",
			status: "ended",
			periodEnd: null,
			cancelAtPeriodEnd: false,
			subscriptionId: null,
			paying: false,
			unplaced,
			customerEmail: email,
		});
		if (listed === null) return ended([{ kind: "unreadable" }]);
		const unplaced = listed
			.filter((sub) => plusItemOf(sub) === null)
			.map(
				(sub): Unplaced =>
					isRecord(sub) && typeof sub.id === "string" && sub.id
						? { kind: "subscription", id: sub.id }
						: { kind: "unreadable" },
			);
		const plus =
			listed.find(
				(sub) => plusItemOf(sub) !== null && sub.status !== "trialing",
			) ?? listed.find((sub) => plusItemOf(sub) !== null);
		if (!plus) return ended(unplaced);
		const item = plusItemOf(plus);
		return {
			plan: "plus",
			status: "active",
			periodEnd: periodBoundMs(plus, item, "current_period_end"),
			cancelAtPeriodEnd: plus.cancel_at_period_end === true,
			subscriptionId: typeof plus.id === "string" ? plus.id : null,
			paying: plus.status !== "trialing",
			unplaced,
			customerEmail: email,
		};
	}

	async function stateOf(
		accountId: string,
		directCustomerId?: string | null,
	): Promise<SubscriptionState> {
		return stateFrom(await listedFor(accountId, directCustomerId));
	}

	async function subscriptionOfInvoice(
		accountId: string,
		invoiceId: unknown,
	): Promise<string | null> {
		if (typeof invoiceId !== "string" || !invoiceId) return null;
		const response = await api(
			"GET",
			`/invoices/${encodeURIComponent(invoiceId)}`,
		);
		if (response.status === 404) return null;
		if (response.status === 401 || response.status === 403)
			throw new NotRevoked(accountId, invoiceId, response.status);
		const invoice = await ok<Record<string, unknown>>(response, "invoice");
		// Basil: `invoice.parent.subscription_details.subscription`; fallback: `invoice.subscription`.
		const basilSub =
			isRecord(invoice.parent) &&
			isRecord(invoice.parent.subscription_details) &&
			typeof invoice.parent.subscription_details.subscription === "string"
				? invoice.parent.subscription_details.subscription
				: null;
		if (basilSub) return basilSub;
		return typeof invoice.subscription === "string"
			? invoice.subscription
			: null;
	}

	/** Basil maps PaymentIntent → Invoice via `/v1/invoice_payments`. */
	async function invoiceOfPaymentIntent(
		accountId: string,
		paymentIntentId: unknown,
	): Promise<string | null> {
		if (typeof paymentIntentId !== "string" || !paymentIntentId) return null;
		const response = await api(
			"GET",
			`/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=${encodeURIComponent(paymentIntentId)}`,
		);
		if (response.status === 404) return null;
		if (response.status === 401 || response.status === 403)
			throw new NotRevoked(accountId, paymentIntentId, response.status);
		const list = await ok<{ data?: unknown }>(response, "invoice payments");
		if (!Array.isArray(list.data)) return null;
		for (const entry of list.data) {
			if (isRecord(entry) && typeof entry.invoice === "string")
				return entry.invoice;
		}
		return null;
	}

	async function fetchCharge(
		refAccountId: string,
		chargeId: unknown,
	): Promise<Record<string, unknown> | null> {
		if (typeof chargeId !== "string" || !chargeId) return null;
		const response = await api(
			"GET",
			`/charges/${encodeURIComponent(chargeId)}`,
		);
		if (response.status === 404) return null;
		if (response.status === 401 || response.status === 403)
			throw new NotRevoked(refAccountId, chargeId, response.status);
		return ok<Record<string, unknown>>(response, "charge");
	}

	async function revokePlus(
		accountId: string,
		subscriptionId: string | null,
		ref: string,
		directCustomerId?: string | null,
		orderMadeAtMs?: number,
	): Promise<SubscriptionState> {
		const read = await listedFor(accountId, directCustomerId);
		const state = stateFrom(read);
		if (state.status !== "active") return state;
		if (!subscriptionId) {
			// A full refund or lost dispute on an active Plus Account could not be mapped to a
			// subscription ID: alert the owner instead of silently leaving Plus running.
			throw new NotRevoked(accountId, ref, 404);
		}
		if (state.subscriptionId !== subscriptionId) return state;
		const plus = read.listed?.find(
			(sub) => isRecord(sub) && sub.id === subscriptionId,
		);
		const periodStartMs = plus
			? periodBoundMs(plus, plusItemOf(plus), "current_period_start")
			: null;
		if (
			orderMadeAtMs !== undefined &&
			periodStartMs !== null &&
			orderMadeAtMs < periodStartMs - PERIOD_START_SLACK_MS
		)
			return state;
		const response = await api(
			"DELETE",
			`/subscriptions/${encodeURIComponent(subscriptionId)}`,
		);
		if (
			!response.ok &&
			response.status !== 404 &&
			!(await alreadyCanceled(response))
		) {
			console.error(
				"billing: could not revoke a refunded or charged-back subscription",
				{
					provider: "stripe",
					subscription: subscriptionId,
					status: response.status,
				},
			);
			throw new NotRevoked(accountId, subscriptionId, response.status);
		}
		return stateFrom({
			...read,
			listed: (read.listed ?? []).filter(
				(sub) => !isRecord(sub) || sub.id !== subscriptionId,
			),
		});
	}

	async function signed(request: Request, body: string): Promise<boolean> {
		const secret = env.STRIPE_WEBHOOK_SECRET;
		if (!secret) return false;
		const header = request.headers.get("stripe-signature");
		if (!header || header.length > MAX_SIGNATURE_HEADER_LEN) return false;
		let timestamp: string | null = null;
		const v1s: string[] = [];
		for (const part of header.split(",")) {
			const eq = part.indexOf("=");
			if (eq <= 0) continue;
			const k = part.slice(0, eq).trim();
			const v = part.slice(eq + 1).trim();
			if (k === "t") {
				if (timestamp !== null) return false;
				timestamp = v;
			} else if (k === "v1") {
				v1s.push(v);
			}
		}
		if (!timestamp || !/^\d+$/.test(timestamp) || v1s.length === 0)
			return false;
		const age = Math.abs(clock.now() / 1000 - Number(timestamp));
		if (age > TOLERANCE_S) return false;
		const key = await crypto.subtle.importKey(
			"raw",
			encoder.encode(secret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const expected = new Uint8Array(
			await crypto.subtle.sign(
				"HMAC",
				key,
				encoder.encode(`${timestamp}.${body}`),
			),
		);
		for (const sig of v1s.slice(0, MAX_SIGNATURES)) {
			const given = fromHex(sig);
			if (
				given &&
				given.length === expected.length &&
				crypto.subtle.timingSafeEqual(given, expected)
			)
				return true;
		}
		return false;
	}

	return {
		name: "stripe",

		async startCheckout({ account, launchDiscount, successUrl }) {
			const customerId = await findOrCreateCustomer(account.id, account.email);
			const form: Record<string, string> = {
				mode: "subscription",
				"managed_payments[enabled]": "true",
				customer: customerId,
				client_reference_id: account.id,
				"line_items[0][price]": prices.annual.productId,
				"line_items[0][quantity]": "1",
				success_url: successUrl,
				"subscription_data[metadata][account_id]": account.id,
			};
			if (launchDiscount) {
				form["discounts[0][coupon]"] = prices.annualLaunch.discountId;
			}
			const session = await ok<{ url?: unknown; expires_at?: unknown }>(
				await api("POST", "/checkout/sessions", form),
				"checkout",
			);
			if (typeof session.url !== "string")
				throw new ProviderError("stripe checkout: no url");
			const expiresAt =
				typeof session.expires_at === "number" &&
				Number.isFinite(session.expires_at)
					? session.expires_at * 1000
					: null;
			return { url: session.url, expiresAt };
		},

		async openPortal(accountId, returnUrl) {
			const customers = await findCustomers(accountId);
			if (!customers[0]) throw new ProviderError("stripe portal: no customer");
			const session = await ok<{ url?: unknown }>(
				await api("POST", "/billing_portal/sessions", {
					customer: customers[0].id,
					return_url: returnUrl,
				}),
				"portal",
			);
			if (typeof session.url !== "string")
				throw new ProviderError("stripe portal: no url");
			return session.url;
		},

		async parseWebhook(request): Promise<ParsedWebhook> {
			const body = await readCapped(request, MAX_WEBHOOK_BYTES);
			if (body === null) return { verified: false, tooLarge: true };
			if (!(await signed(request, body))) return { verified: false };
			let payload: unknown;
			try {
				payload = JSON.parse(body);
			} catch {
				return { verified: true, event: null };
			}
			if (!isRecord(payload) || typeof payload.type !== "string")
				return { verified: true, event: null };
			const data = isRecord(payload.data) ? payload.data : {};
			const obj = isRecord(data.object) ? data.object : {};
			const kind = kindOf(payload.type, obj);
			if (!kind) return { verified: true, event: null };

			// Disputes carry `charge` / `payment_intent`, not `customer` or `metadata.account_id`.
			let customerId = typeof obj.customer === "string" ? obj.customer : null;
			let paymentIntentId =
				typeof obj.payment_intent === "string" ? obj.payment_intent : null;
			let invoiceId = typeof obj.invoice === "string" ? obj.invoice : null;
			let accountId = accountIdFromObject(obj);

			if (kind === "charged_back" && (!customerId || !paymentIntentId)) {
				const charge = await fetchCharge(accountId ?? "unknown", obj.charge);
				if (charge) {
					if (!customerId && typeof charge.customer === "string")
						customerId = charge.customer;
					if (!paymentIntentId && typeof charge.payment_intent === "string")
						paymentIntentId = charge.payment_intent;
					if (!invoiceId && typeof charge.invoice === "string")
						invoiceId = charge.invoice;
				}
			}

			if (!accountId && customerId) {
				const customer = await getCustomer(customerId);
				if (
					customer?.metadata &&
					typeof customer.metadata.account_id === "string"
				)
					accountId = customer.metadata.account_id;
			}
			if (!accountId) return { verified: true, event: null };

			const asOf = clock.now();
			let state: SubscriptionState;
			if (kind === "refunded" && obj.refunded === true) {
				const resolvedInvoice =
					invoiceId ??
					(await invoiceOfPaymentIntent(accountId, paymentIntentId));
				const subId = await subscriptionOfInvoice(accountId, resolvedInvoice);
				const madeAtMs =
					typeof obj.created === "number" ? obj.created * 1000 : undefined;
				const ref =
					typeof obj.id === "string" ? obj.id : (paymentIntentId ?? accountId);
				state = await revokePlus(accountId, subId, ref, customerId, madeAtMs);
			} else if (kind === "charged_back") {
				const resolvedInvoice =
					invoiceId ??
					(await invoiceOfPaymentIntent(accountId, paymentIntentId));
				const subId = await subscriptionOfInvoice(accountId, resolvedInvoice);
				const ref =
					typeof obj.id === "string"
						? obj.id
						: typeof obj.charge === "string"
							? obj.charge
							: accountId;
				state = await revokePlus(accountId, subId, ref, customerId);
			} else {
				state = await stateOf(accountId, customerId);
			}
			return { verified: true, event: { kind, accountId, state, asOf } };
		},

		readState: (accountId) => stateOf(accountId),

		async updateCustomerEmail(accountId, email) {
			const customers = await findCustomers(accountId);
			for (const customer of customers) {
				const response = await api(
					"POST",
					`/customers/${encodeURIComponent(customer.id)}`,
					{ email },
				);
				if (response.status === 404 || response.ok) continue;
				throw new ProviderError(`stripe customer email: ${response.status}`);
			}
		},

		async eraseCustomer(accountId) {
			const customers = await findCustomers(accountId);
			for (const customer of customers) {
				const response = await api(
					"DELETE",
					`/customers/${encodeURIComponent(customer.id)}`,
				);
				if (response.status === 404 || response.ok) continue;
				throw new ProviderError(`stripe erase: ${response.status}`);
			}
		},
	};
}
