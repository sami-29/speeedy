import type { PlanId, Provider } from "@speeedy/contracts";

/** Something a provider listed for a customer that its adapter could not place. */
export type Unplaced =
	/** A subscription to a product the adapter does not know, by its ID. */
	| { kind: "subscription"; id: string }
	/** A list, or an entry in it, in a shape the adapter does not know. */
	| { kind: "unreadable" };

/** What a provider says an Account's subscription is, as of one moment. */
export interface SubscriptionState {
	plan: PlanId;
	status: "active" | "ended";
	/** When the paid period ends, if a subscription is running. */
	periodEnd: number | null;
	cancelAtPeriodEnd: boolean;
	subscriptionId: string | null;
	/** Plus is running and paid for, not a trial: the Account has paid. */
	paying: boolean;
	/**
	 * What the provider listed that the adapter could not place. Empty is a definite answer.
	 * Erasing the customer would cancel whatever is listed here, so the sweep erases only on
	 * an empty list.
	 */
	unplaced: Unplaced[];
	/**
	 * The email address the provider's Customer has, or null when there is no Customer or the
	 * adapter could not read one.
	 */
	customerEmail: string | null;
}

/**
 * The lifecycle step a webhook reports. `changed` is a provider's catch-all: something about
 * the customer changed, and only the state says what.
 */
export type BillingEventKind =
	| "started"
	| "renewed"
	| "cancel_scheduled"
	| "ended"
	| "refunded"
	/** A chargeback the seller lost: the payment is taken back. */
	| "charged_back"
	| "changed";

/** A verified webhook, in Speeedy's words. */
export interface BillingEvent {
	kind: BillingEventKind;
	accountId: string;
	/** The provider's state for the Account, read when the event was handled. */
	state: SubscriptionState;
	/** When `state` was read. A row never moves back to an older read. */
	asOf: number;
}

export type ParsedWebhook =
	/** The signature or the timestamp did not check out, or the body was too big to check. */
	| { verified: false; tooLarge?: true }
	/** Verified, but about nothing Speeedy tracks: acknowledge it and move on. */
	| { verified: true; event: null }
	| { verified: true; event: BillingEvent };

export interface CheckoutInput {
	account: { id: string; email: string };
	/** Pre-apply the launch discount on annual. */
	launchDiscount: boolean;
	/** Where the provider sends the buyer after paying. */
	successUrl: string;
}

export interface OpenedCheckout {
	url: string;
	/** When the provider stops taking payment on it, if it says. */
	expiresAt: number | null;
}

/**
 * The billing seam (ADR 0002). Each provider is one adapter, and only an adapter talks to
 * its provider. The provider's customer is keyed by the Speeedy Account ID.
 */
export interface BillingProvider {
	readonly name: Provider;
	/** A hosted checkout for Plus that offers annual, then monthly. */
	startCheckout(input: CheckoutInput): Promise<OpenedCheckout>;
	/** A fresh link into the provider's billing portal for this Account. */
	openPortal(accountId: string, returnUrl: string): Promise<string>;
	parseWebhook(request: Request): Promise<ParsedWebhook>;
	/** What the provider says now; for the cron, when a webhook may have been lost. */
	readState(accountId: string): Promise<SubscriptionState>;
	/**
	 * The provider's customer record takes the Account's new email address. No customer yet is
	 * nothing to update: one made later reports its address in `SubscriptionState`.
	 */
	updateCustomerEmail(accountId: string, email: string): Promise<void>;
	/** Ends any subscription now and deletes or anonymizes the customer record. */
	eraseCustomer(accountId: string): Promise<void>;
}

/** A provider call that failed: the route answers 502 and nothing in D1 changes. */
export class ProviderError extends Error {}

/**
 * A refunded or charged-back subscription the provider would not revoke: billing alerts the
 * owner, who revokes it by hand.
 */
export class NotRevoked extends ProviderError {
	readonly accountId: string;
	/** The subscription's ID, or the order's when the order could not be read. */
	readonly ref: string;
	/** The provider's HTTP status. */
	readonly status: number;

	/**
	 * Whether a retry cannot get through: the token lacks the scope, or the provider will not
	 * have it (401, 403). The webhook is acknowledged, and the alert hands it to the owner.
	 */
	get final(): boolean {
		return this.status === 401 || this.status === 403;
	}

	constructor(accountId: string, ref: string, status: number) {
		super(`not revoked: ${status}`);
		this.accountId = accountId;
		this.ref = ref;
		this.status = status;
	}
}
