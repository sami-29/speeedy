import type { Entitlement, PlanId, Provider } from "@speeedy/contracts";
import type { BillingEvent } from "./provider";

/**
 * The Account's Plus entitlement, or null if it never had one. This row is the only billing
 * state other modules read; pass it to the plan lookups in `@speeedy/contracts`.
 */
export async function entitlementOf(
	env: Env,
	accountId: string,
): Promise<Entitlement | null> {
	const row = await env.DB.prepare(
		"SELECT plan, status FROM billing_entitlements WHERE account_id = ?1",
	)
		.bind(accountId)
		.first<{ plan: PlanId; status: Entitlement["status"] }>();
	return row ? { plan: row.plan, status: row.status } : null;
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
	await env.DB.batch([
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
			active ? asOf : null,
			asOf,
		),
		env.DB.prepare(
			`UPDATE billing_entitlements SET first_active_at = ?2
			 WHERE account_id = ?1 AND ?3 AND (first_active_at IS NULL OR first_active_at > ?2)`,
		).bind(accountId, asOf, active ? 1 : 0),
	]);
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
