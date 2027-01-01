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

// Polar's API version, pinned: unpinned requests follow each quarterly release.
const API_VERSION = "2026-10";
// Standard Webhooks: a delivery older or newer than this is refused as a replay.
const TOLERANCE_S = 5 * 60;
// Signatures tried per delivery: a rotation sends two, so a long list is only an attack.
const MAX_SIGNATURES = 5;
const MAX_WEBHOOK_BYTES = 256 * 1024;
// An order made this long before its subscription's current period started still pays for it:
// a first order can be stamped a moment before the period it opens. Plus's shortest period is
// a month, so an order of the period before is weeks earlier.
const PERIOD_START_SLACK_MS = 24 * 60 * 60 * 1000;
// A Polar call that has not answered by then fails, so a hung origin cannot hold the cron
// (and auth's sweep after it) past its limit.
const TIMEOUT_MS = 10_000;

const prices = PLANS.plus.prices.polar;
const PLUS_PRODUCTS = new Set<string>([
	prices.annual.productId,
	prices.monthly.productId,
]);

const encoder = new TextEncoder();
const fromBase64 = (text: string) =>
	Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

interface StateSubscription {
	id?: unknown;
	status?: unknown;
	product_id?: unknown;
	current_period_start?: unknown;
	current_period_end?: unknown;
	cancel_at_period_end?: unknown;
}

/** What Customer State says: see `listedFor`. */
interface CustomerRead {
	listed: StateSubscription[] | null;
	email: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

/** Polar answers 403 AlreadyCanceledSubscription when a subscription is already canceled. */
async function alreadyCanceled(response: Response): Promise<boolean> {
	if (response.status !== 403) return false;
	try {
		const body: unknown = await response.json();
		return isRecord(body) && body.error === "AlreadyCanceledSubscription";
	} catch {
		return false;
	}
}

/** Which lifecycle step a Polar event is, or null for one Speeedy does not track. */
function kindOf(
	type: string,
	data: Record<string, unknown>,
): BillingEventKind | null {
	switch (type) {
		case "subscription.active":
			return "started";
		case "subscription.canceled":
			return data.cancel_at_period_end === true
				? "cancel_scheduled"
				: "changed";
		case "subscription.revoked":
			return "ended";
		case "order.paid":
			return data.billing_reason === "subscription_cycle"
				? "renewed"
				: "changed";
		case "order.refunded":
			return "refunded";
		// Only a lost dispute changes Plus: a prevented one Polar refunds and ends itself.
		case "dispute.created":
		case "dispute.updated":
			return data.status === "lost" ? "charged_back" : null;
		case "subscription.uncanceled":
		case "customer.state_changed":
			return "changed";
		default:
			return null;
	}
}

/** The Speeedy Account an event is about: the customer's external ID. */
function accountOf(type: string, data: Record<string, unknown>): string | null {
	const external = type.startsWith("customer.")
		? data.external_id
		: isRecord(data.customer)
			? data.customer.external_id
			: undefined;
	return typeof external === "string" && external ? external : null;
}

export function polarProvider(env: Env): BillingProvider {
	const base = `${env.POLAR_API_HOST}/v1`;

	async function api(
		method: string,
		path: string,
		body?: unknown,
	): Promise<Response> {
		let response: Response;
		try {
			response = await fetch(`${base}${path}`, {
				method,
				headers: {
					authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`,
					"polar-version": API_VERSION,
					...(body === undefined ? {} : { "content-type": "application/json" }),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
		} catch {
			throw new ProviderError(`polar ${method} ${path}: network`);
		}
		return response;
	}

	async function ok<T>(response: Response, what: string): Promise<T> {
		if (!response.ok)
			throw new ProviderError(`polar ${what}: ${response.status}`);
		try {
			return (await response.json()) as T;
		} catch {
			// A 2xx that is not JSON: a proxy's page, or a body cut short.
			throw new ProviderError(`polar ${what}: not json`);
		}
	}

	/**
	 * Customer State: its subscriptions, which are only those active or trialing (an empty list
	 * when there is no customer, never bought or erased; null for a shape not known), and the
	 * customer's email address (null when there is no customer, or none could be read).
	 */
	async function listedFor(accountId: string): Promise<CustomerRead> {
		const response = await api(
			"GET",
			`/customers/external/${encodeURIComponent(accountId)}/state`,
		);
		if (response.status === 404) return { listed: [], email: null };
		const state = await ok<{ active_subscriptions?: unknown; email?: unknown }>(
			response,
			"customer state",
		);
		return {
			listed: Array.isArray(state?.active_subscriptions)
				? (state.active_subscriptions as StateSubscription[])
				: null,
			email: typeof state?.email === "string" ? state.email : null,
		};
	}

	async function stateOf(accountId: string): Promise<SubscriptionState> {
		return stateFrom(await listedFor(accountId));
	}

	/**
	 * Ends the Account's Plus subscription if it is the one named: Polar keeps a subscription
	 * running through a refund or a lost dispute, and the entitlement honours only paid time
	 * (ADR 0002). For a refund, `orderMadeAt` is when the refunded order was made: an order of
	 * an earlier period leaves the period being used, which is paid for, running. Returns the
	 * state after.
	 */
	async function revokePlus(
		accountId: string,
		subscriptionId: unknown,
		orderMadeAt?: unknown,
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
		const madeAt = Date.parse(String(orderMadeAt));
		const periodStart = Date.parse(String(plus?.current_period_start));
		// Unreadable times revoke: a refund that may be of this period ends Plus.
		if (madeAt < periodStart - PERIOD_START_SLACK_MS) return state;
		const response = await api(
			"DELETE",
			`/subscriptions/${encodeURIComponent(subscriptionId)}`,
		);
		// Already gone, or already set to cancel at period end, ends Plus locally.
		if (
			!response.ok &&
			response.status !== 404 &&
			!(await alreadyCanceled(response))
		) {
			// Billing alerts the owner, who revokes by hand if retries keep failing (a token
			// without subscriptions:write, say). The line is for `wrangler tail`.
			console.error(
				"billing: could not revoke a refunded or charged-back subscription",
				{
					provider: "polar",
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

	/** The subscription an order paid for, from Polar; for a dispute, which names only the order. */
	async function subscriptionOfOrder(
		accountId: string,
		orderId: unknown,
	): Promise<unknown> {
		if (typeof orderId !== "string" || !orderId) return null;
		const response = await api("GET", `/orders/${encodeURIComponent(orderId)}`);
		if (response.status === 404) return null;
		// A token without orders:read: the owner finds the order by its ID and revokes by hand.
		if (response.status === 401 || response.status === 403)
			throw new NotRevoked(accountId, orderId, response.status);
		const order = await ok<{ subscription_id?: unknown }>(response, "order");
		return order.subscription_id;
	}

	/** What the adapter reports for Customer State's subscriptions. */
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
		const onPlusProduct = (sub: StateSubscription) =>
			isRecord(sub) &&
			typeof sub.product_id === "string" &&
			PLUS_PRODUCTS.has(sub.product_id);
		const unplaced = listed
			.filter((sub) => !onPlusProduct(sub))
			.map(
				(sub): Unplaced =>
					isRecord(sub) && typeof sub.id === "string"
						? { kind: "subscription", id: sub.id }
						: { kind: "unreadable" },
			);
		const plus = listed.find(onPlusProduct);
		if (!plus) return ended(unplaced);
		const periodEnd = Date.parse(String(plus.current_period_end));
		return {
			plan: "plus",
			status: "active",
			periodEnd: Number.isFinite(periodEnd) ? periodEnd : null,
			cancelAtPeriodEnd: plus.cancel_at_period_end === true,
			subscriptionId: typeof plus.id === "string" ? plus.id : null,
			// Customer State also lists trials; a trial gives Plus but is not a payment.
			paying: plus.status === "active",
			unplaced,
			customerEmail: email,
		};
	}

	/** Standard Webhooks: HMAC-SHA256 over `id.timestamp.body`, any `v1` signature. */
	async function signed(request: Request, body: string): Promise<boolean> {
		const id = request.headers.get("webhook-id");
		const timestamp = request.headers.get("webhook-timestamp");
		const signatures = request.headers.get("webhook-signature");
		if (!id || !timestamp || !signatures || !/^\d+$/.test(timestamp))
			return false;
		if (Math.abs(clock.now() / 1000 - Number(timestamp)) > TOLERANCE_S)
			return false;
		const secret = env.POLAR_WEBHOOK_SECRET;
		if (!secret?.startsWith("whsec_")) return false;
		const key = await crypto.subtle.importKey(
			"raw",
			fromBase64(secret.slice("whsec_".length)),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		// One HMAC of the body, however many signatures came with it.
		const expected = new Uint8Array(
			await crypto.subtle.sign(
				"HMAC",
				key,
				encoder.encode(`${id}.${timestamp}.${body}`),
			),
		);
		for (const entry of signatures.split(" ").slice(0, MAX_SIGNATURES)) {
			const [version, signature] = entry.split(",");
			if (version !== "v1" || !signature) continue;
			let bytes: Uint8Array;
			try {
				bytes = fromBase64(signature);
			} catch {
				continue;
			}
			if (
				bytes.byteLength === expected.byteLength &&
				crypto.subtle.timingSafeEqual(bytes, expected)
			)
				return true;
		}
		return false;
	}

	return {
		name: "polar",

		async startCheckout({ account, launchDiscount, successUrl }) {
			const checkout = await ok<{ url?: unknown; expires_at?: unknown }>(
				await api("POST", "/checkouts/", {
					// Annual first: Polar selects the first product by default.
					products: [prices.annual.productId, prices.monthly.productId],
					external_customer_id: account.id,
					// The checkout's email must be the Account's, or Polar links another customer.
					customer_email: account.email,
					success_url: successUrl,
					// The launch discount is pre-applied here; readers may also type a code.
					allow_discount_codes: true,
					...(launchDiscount
						? { discount_id: prices.annualLaunch.discountId }
						: {}),
				}),
				"checkout",
			);
			if (typeof checkout.url !== "string")
				throw new ProviderError("polar checkout: no url");
			const expiresAt = Date.parse(String(checkout.expires_at));
			return {
				url: checkout.url,
				expiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
			};
		},

		async openPortal(accountId, returnUrl) {
			const session = await ok<{ customer_portal_url?: unknown }>(
				await api("POST", "/customer-sessions/", {
					external_customer_id: accountId,
					return_url: returnUrl,
				}),
				"customer session",
			);
			if (typeof session.customer_portal_url !== "string")
				throw new ProviderError("polar customer session: no url");
			return session.customer_portal_url;
		},

		async parseWebhook(request): Promise<ParsedWebhook> {
			const body = await readCapped(request, MAX_WEBHOOK_BYTES);
			if (body === null) return { verified: false, tooLarge: true };
			if (!(await signed(request, body))) return { verified: false };
			let payload: unknown;
			try {
				payload = JSON.parse(body);
			} catch {
				// Polar's own, but unreadable: a 4xx would count toward disabling the endpoint.
				return { verified: true, event: null };
			}
			if (!isRecord(payload) || typeof payload.type !== "string")
				return { verified: true, event: null };
			const data = isRecord(payload.data) ? payload.data : {};
			const kind = kindOf(payload.type, data);
			const accountId = accountOf(payload.type, data);
			if (!kind || !accountId) return { verified: true, event: null };
			// Delivery order is not guaranteed, so the event only says when to look: the state
			// comes from Polar now, and `asOf` lets a slower, older read lose to this one.
			const asOf = clock.now();
			// A full refund only: a partial one is a goodwill credit, and Plus stays.
			const state =
				kind === "refunded" && data.status === "refunded"
					? await revokePlus(accountId, data.subscription_id, data.created_at)
					: kind === "charged_back"
						? await revokePlus(
								accountId,
								await subscriptionOfOrder(accountId, data.order_id),
							)
						: await stateOf(accountId);
			return { verified: true, event: { kind, accountId, state, asOf } };
		},

		readState: stateOf,

		async updateCustomerEmail(accountId, email) {
			const response = await api(
				"PATCH",
				`/customers/external/${encodeURIComponent(accountId)}`,
				{ email },
			);
			// No customer yet: a checkout not paid. One made later is caught by its webhook.
			if (response.status === 404 || response.ok) return;
			throw new ProviderError(`polar customer email: ${response.status}`);
		},

		async eraseCustomer(accountId) {
			const response = await api(
				"DELETE",
				`/customers/external/${encodeURIComponent(accountId)}?anonymize=true`,
			);
			// Already gone is erased.
			if (response.status === 404 || response.ok) return;
			throw new ProviderError(`polar erase: ${response.status}`);
		},
	};
}
