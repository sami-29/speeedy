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
const API_VERSION = "2025-03-31.basil";
// Stripe-Signature: a delivery older or newer than this is refused as a replay.
const TOLERANCE_S = 5 * 60;
// Signatures tried per delivery: a rotation sends two, so a long list is only an attack.
const MAX_SIGNATURES = 5;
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
	id?: unknown;
	email?: unknown;
	deleted?: unknown;
	metadata?: unknown;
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
	if (
		isRecord(obj.subscription_details) &&
		isRecord(obj.subscription_details.metadata) &&
		typeof obj.subscription_details.metadata.account_id === "string"
	)
		return obj.subscription_details.metadata.account_id;
	return null;
}

function priceIdOf(sub: StripeSubscription): string | null {
	if (!isRecord(sub.items) || !Array.isArray(sub.items.data)) return null;
	const first = sub.items.data[0];
	if (!isRecord(first) || !isRecord(first.price)) return null;
	return typeof first.price.id === "string" ? first.price.id : null;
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
	): Promise<Response> {
		if (!env.STRIPE_SECRET_KEY)
			throw new ProviderError("stripe: missing secret key");
		const headers: Record<string, string> = {
			authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
			"stripe-version": API_VERSION,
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

	async function findCustomer(
		accountId: string,
	): Promise<StripeCustomer | null> {
		if (!SAFE_ACCOUNT_ID.test(accountId)) return null;
		const query = `metadata['account_id']:'${accountId}'`;
		const res = await ok<{ data?: unknown }>(
			await api("GET", `/customers/search?query=${encodeURIComponent(query)}`),
			"customer search",
		);
		if (!Array.isArray(res.data))
			throw new ProviderError("stripe customer search: invalid data");
		const live = res.data.find(
			(item): item is StripeCustomer =>
				isRecord(item) && typeof item.id === "string" && item.deleted !== true,
		);
		return live ?? null;
	}

	async function findOrCreateCustomer(
		accountId: string,
		email: string,
	): Promise<string> {
		const existing = await findCustomer(accountId);
		if (existing && typeof existing.id === "string") return existing.id;
		const created = await ok<{ id?: unknown }>(
			await api("POST", "/customers", {
				email,
				"metadata[account_id]": accountId,
			}),
			"customer create",
		);
		if (typeof created.id !== "string")
			throw new ProviderError("stripe customer create: no id");
		return created.id;
	}

	async function accountIdOfCustomer(
		customerId: unknown,
	): Promise<string | null> {
		if (typeof customerId !== "string" || !customerId) return null;
		const response = await api(
			"GET",
			`/customers/${encodeURIComponent(customerId)}`,
		);
		if (response.status === 404) return null;
		const customer = await ok<StripeCustomer>(response, "customer");
		return isRecord(customer.metadata) &&
			typeof customer.metadata.account_id === "string"
			? customer.metadata.account_id
			: null;
	}

	async function listedFor(accountId: string): Promise<CustomerRead> {
		const customer = await findCustomer(accountId);
		if (!customer || typeof customer.id !== "string")
			return { listed: [], email: null };
		const subs = await ok<{ data?: unknown }>(
			await api(
				"GET",
				`/subscriptions?customer=${encodeURIComponent(customer.id)}&status=active`,
			),
			"subscriptions",
		);
		return {
			listed: Array.isArray(subs.data)
				? (subs.data as StripeSubscription[])
				: null,
			email: typeof customer.email === "string" ? customer.email : null,
		};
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
		const onPlus = (sub: StripeSubscription) => {
			const priceId = priceIdOf(sub);
			return priceId !== null && PLUS_PRICES.has(priceId);
		};
		const unplaced = listed
			.filter((sub) => !onPlus(sub))
			.map(
				(sub): Unplaced =>
					isRecord(sub) && typeof sub.id === "string" && sub.id
						? { kind: "subscription", id: sub.id }
						: { kind: "unreadable" },
			);
		const plus = listed.find(onPlus);
		if (!plus) return ended(unplaced);
		const endS =
			typeof plus.current_period_end === "number"
				? plus.current_period_end
				: Number.NaN;
		return {
			plan: "plus",
			status: "active",
			periodEnd: Number.isFinite(endS) ? endS * 1000 : null,
			cancelAtPeriodEnd: plus.cancel_at_period_end === true,
			subscriptionId: typeof plus.id === "string" ? plus.id : null,
			paying: plus.status !== "trialing",
			unplaced,
			customerEmail: email,
		};
	}

	async function stateOf(accountId: string): Promise<SubscriptionState> {
		return stateFrom(await listedFor(accountId));
	}

	async function subscriptionOfInvoice(
		accountId: string,
		invoiceId: unknown,
	): Promise<unknown> {
		if (typeof invoiceId !== "string" || !invoiceId) return null;
		const response = await api(
			"GET",
			`/invoices/${encodeURIComponent(invoiceId)}`,
		);
		if (response.status === 404) return null;
		if (response.status === 401 || response.status === 403)
			throw new NotRevoked(accountId, invoiceId, response.status);
		const invoice = await ok<{ subscription?: unknown }>(response, "invoice");
		return invoice.subscription;
	}

	async function subscriptionOfCharge(
		accountId: string,
		chargeId: unknown,
	): Promise<unknown> {
		if (typeof chargeId !== "string" || !chargeId) return null;
		const response = await api(
			"GET",
			`/charges/${encodeURIComponent(chargeId)}`,
		);
		if (response.status === 404) return null;
		if (response.status === 401 || response.status === 403)
			throw new NotRevoked(accountId, chargeId, response.status);
		const charge = await ok<{ invoice?: unknown }>(response, "charge");
		return subscriptionOfInvoice(accountId, charge.invoice);
	}

	async function revokePlus(
		accountId: string,
		subscriptionId: unknown,
		orderMadeAtMs?: number,
	): Promise<SubscriptionState> {
		const read = await listedFor(accountId);
		const state = stateFrom(read);
		if (
			typeof subscriptionId !== "string" ||
			state.subscriptionId !== subscriptionId
		)
			return state;
		const plus = read.listed?.find(
			(sub) => isRecord(sub) && sub.id === subscriptionId,
		);
		const periodStartMs =
			typeof plus?.current_period_start === "number"
				? plus.current_period_start * 1000
				: Number.NaN;
		if (
			orderMadeAtMs !== undefined &&
			orderMadeAtMs < periodStartMs - PERIOD_START_SLACK_MS
		)
			return state;
		const response = await api(
			"DELETE",
			`/subscriptions/${encodeURIComponent(subscriptionId)}`,
		);
		if (!response.ok && response.status !== 404) {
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
		if (!header) return false;
		let timestamp: string | null = null;
		const v1s: string[] = [];
		for (const part of header.split(",")) {
			const eq = part.indexOf("=");
			if (eq <= 0) continue;
			const k = part.slice(0, eq).trim();
			const v = part.slice(eq + 1).trim();
			if (k === "t") timestamp = v;
			else if (k === "v1") v1s.push(v);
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
			const customer = await findCustomer(accountId);
			if (!customer || typeof customer.id !== "string")
				throw new ProviderError("stripe portal: no customer");
			const session = await ok<{ url?: unknown }>(
				await api("POST", "/billing_portal/sessions", {
					customer: customer.id,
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
			const accountId =
				accountIdFromObject(obj) ?? (await accountIdOfCustomer(obj.customer));
			if (!accountId) return { verified: true, event: null };
			const asOf = clock.now();
			let state: SubscriptionState;
			if (kind === "refunded" && obj.refunded === true) {
				const subId = await subscriptionOfInvoice(accountId, obj.invoice);
				const madeAtMs =
					typeof obj.created === "number" ? obj.created * 1000 : undefined;
				state = await revokePlus(accountId, subId, madeAtMs);
			} else if (kind === "charged_back") {
				const subId = await subscriptionOfCharge(accountId, obj.charge);
				state = await revokePlus(accountId, subId);
			} else {
				state = await stateOf(accountId);
			}
			return { verified: true, event: { kind, accountId, state, asOf } };
		},

		readState: stateOf,

		async updateCustomerEmail(accountId, email) {
			const customer = await findCustomer(accountId);
			if (!customer || typeof customer.id !== "string") return;
			const response = await api(
				"POST",
				`/customers/${encodeURIComponent(customer.id)}`,
				{ email },
			);
			if (response.status === 404 || response.ok) return;
			throw new ProviderError(`stripe customer email: ${response.status}`);
		},

		async eraseCustomer(accountId) {
			const customer = await findCustomer(accountId);
			if (!customer || typeof customer.id !== "string") return;
			const response = await api(
				"DELETE",
				`/customers/${encodeURIComponent(customer.id)}`,
			);
			if (response.status === 404 || response.ok) return;
			throw new ProviderError(`stripe erase: ${response.status}`);
		},
	};
}
