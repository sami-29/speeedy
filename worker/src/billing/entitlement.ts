import type { Entitlement, PlanId, Provider } from "@speeedy/contracts";
import { clock } from "../auth";
import type { BillingEvent } from "./provider";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How long Plus outlasts its paid period with no word from the provider. A renewal normally
 * lands first; this only ends Plus whose revocation was lost (the cron also asks the
 * provider once the period has passed).
 */
export const PERIOD_GRACE_MS = 3 * DAY_MS;

/**
 * The Account's Plus entitlement, or null if it never had one. This row is the only billing
 * state other modules read; pass it to the plan lookups in `@speeedy/contracts`.
 */
export async function entitlementOf(
	env: Env,
	accountId: string,
	now = clock.now(),
): Promise<Entitlement | null> {
	const row = await env.DB.prepare(
		`SELECT plan, status, period_end FROM billing_entitlements WHERE account_id = ?1`,
	)
		.bind(accountId)
		.first<{
			plan: PlanId;
			status: Entitlement["status"];
			period_end: number | null;
		}>();
	if (!row) return null;
	const lapsed =
		row.period_end !== null && row.period_end + PERIOD_GRACE_MS <= now;
	return { plan: row.plan, status: lapsed ? "ended" : row.status };
}

/** The provider that holds the Account's subscription, or null if none ever has. */
export async function subscriptionProvider(
	env: Env,
	accountId: string,
): Promise<string | null> {
	const row = await env.DB.prepare(
		`SELECT provider FROM billing_entitlements WHERE account_id = ?1`,
	)
		.bind(accountId)
		.first<{ provider: string }>();
	return row?.provider ?? null;
}

/** Whether the Account has Plus now. */
export async function isActive(env: Env, accountId: string): Promise<boolean> {
	return (await entitlementOf(env, accountId))?.status === "active";
}

/**
 * Records what the provider said in a webhook. A read older than the row's loses, so events
 * handled out of order end in the newest state; a row is written even for an Account with
 * nothing running, so that newer read is there to win. Seeing Plus running marks the
 * Account as paid, whichever read is newer. An Account that no longer exists gets nothing.
 */
export async function applyBillingEvent(
	env: Env,
	provider: Provider,
	{ accountId, state, asOf }: BillingEvent,
): Promise<void> {
	const active = state.status === "active";
	const paying = active && state.paying;
	const [written] = await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, period_end,
			   cancel_at_period_end, provider, provider_subscription_id, first_active_at, as_of)
			 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM auth_accounts WHERE id = ?1
			 ON CONFLICT (account_id) DO UPDATE SET
			   plan = excluded.plan, status = excluded.status, period_end = excluded.period_end,
			   cancel_at_period_end = excluded.cancel_at_period_end,
			   provider = excluded.provider,
			   provider_subscription_id = excluded.provider_subscription_id,
			   as_of = excluded.as_of
			 WHERE excluded.as_of >= billing_entitlements.as_of`,
		).bind(
			accountId,
			state.plan,
			state.status,
			state.periodEnd,
			state.cancelAtPeriodEnd ? 1 : 0,
			provider,
			state.subscriptionId,
			paying ? asOf : null,
			asOf,
		),
		env.DB.prepare(
			`UPDATE billing_entitlements SET first_active_at = ?2
			 WHERE account_id = ?1 AND ?3 AND (first_active_at IS NULL OR first_active_at > ?2)`,
		).bind(accountId, asOf, paying ? 1 : 0),
	]);
	if (active && written?.meta.changes === 0) {
		const account = await env.DB.prepare(
			"SELECT 1 FROM auth_accounts WHERE id = ?1",
		)
			.bind(accountId)
			.first();
		// Someone is paying for an Account Speeedy no longer has: the owner must refund it.
		// The provider's subscription ID finds it; no address is logged.
		if (!account)
			console.error(
				`billing: ${provider} subscription ${state.subscriptionId} has no Account`,
			);
	}
}

/** Notes that the Account opened a checkout, so auth's sweep leaves it to billing's. */
export async function recordCheckout(
	env: Env,
	accountId: string,
	provider: Provider,
	now: number,
): Promise<void> {
	await env.DB.prepare(
		`INSERT INTO billing_customers (account_id, provider, checkout_at) VALUES (?1, ?2, ?3)
		 ON CONFLICT (account_id) DO UPDATE SET provider = ?2, checkout_at = ?3`,
	)
		.bind(accountId, provider, now)
		.run();
}

/** Whether the Account has ever had Plus running: it has paid. */
export async function hasPaid(env: Env, accountId: string): Promise<boolean> {
	const row = await env.DB.prepare(
		`SELECT 1 FROM billing_entitlements
		 WHERE account_id = ?1 AND first_active_at IS NOT NULL`,
	)
		.bind(accountId)
		.first();
	return row !== null;
}
