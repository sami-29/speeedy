import type { PlanId, Provider } from "@speeedy/contracts";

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

/**
 * The billing seam (ADR 0002). Each provider is one adapter, and only an adapter talks to
 * its provider. The provider's customer is keyed by the Speeedy Account ID.
 */
export interface BillingProvider {
	readonly name: Provider;
	/** A hosted checkout for Plus that offers annual, then monthly; returns its URL. */
	startCheckout(input: CheckoutInput): Promise<string>;
	/** A fresh link into the provider's billing portal for this Account. */
	openPortal(accountId: string, returnUrl: string): Promise<string>;
	parseWebhook(request: Request): Promise<ParsedWebhook>;
	/** What the provider says now; for the cron, when a webhook may have been lost. */
	readState(accountId: string): Promise<SubscriptionState>;
	/** The provider's customer record takes the Account's new email address. */
	updateCustomerEmail(accountId: string, email: string): Promise<void>;
	/** Ends any subscription now and deletes or anonymizes the customer record. */
	eraseCustomer(accountId: string): Promise<void>;
}

/** A provider call that failed: the route answers 502 and nothing in D1 changes. */
export class ProviderError extends Error {}
