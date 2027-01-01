import type { Entitlement, PlanId, Provider } from "@speeedy/contracts";
import { clock } from "../auth";
import { raiseAlert } from "./alerts";
import type { BillingEvent } from "./provider";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How long Plus outlasts its paid period with no word from the provider. A renewal normally
 * lands first; this only ends Plus whose revocation was lost (the cron also asks the
 * provider once the period has passed).
 */
export const PERIOD_GRACE_MS = 3 * DAY_MS;
/** How long the synced copy stays after Plus ends (privacy policy). */
export const ENDED_PLUS_GRACE_MS = 30 * DAY_MS;

/**
 * The Account's Plus entitlement, or null if it never had one. This row is the only billing
 * state other modules read; pass it to the plan lookups in `@speeedy/contracts`. It carries
 * the extra Voice Hours the owner gave the Account (ticket 102), which those lookups count
 * only while Plus runs.
 */
export async function entitlementOf(
	env: Env,
	accountId: string,
	now?: number,
): Promise<Entitlement | null> {
	return (await entitlementSnapshot(env, accountId, now)).entitlement;
}

/** Read the billing period and plan together, using the time the read completes. */
export async function entitlementSnapshot(
	env: Env,
	accountId: string,
	at?: number,
) {
	const row = await env.DB.prepare(
		`SELECT e.plan, e.status, e.period_end, a.extra_voice_hours
		 FROM billing_entitlements e JOIN auth_accounts a ON a.id = e.account_id
		 WHERE e.account_id = ?1`,
	)
		.bind(accountId)
		.first<{
			plan: PlanId;
			status: Entitlement["status"];
			period_end: number | null;
			extra_voice_hours: number;
		}>();
	const now = at ?? clock.now();
	if (!row) return { now, entitlement: null, periodEnd: null };
	const lapsed =
		row.period_end !== null && row.period_end + PERIOD_GRACE_MS <= now;
	const entitlement: Entitlement = {
		plan: row.plan,
		status: lapsed ? "ended" : row.status,
		extraVoiceHours: row.extra_voice_hours,
	};
	return { now, entitlement, periodEnd: row.period_end };
}

/**
 * When a paid Plus ended, and until when its synced copy is kept (ticket 56):
 * null while Plus runs, and for an Account that never paid. A period that lapsed before the
 * daily Cron marked it ended counts from the end of its grace, as `entitlementOf` does.
 */
export async function plusEnded(
	env: Env,
	accountId: string,
	now = clock.now(),
): Promise<{ endedAt: number; keptUntil: number } | null> {
	const row = await env.DB.prepare(
		`SELECT status, period_end, ended_at, as_of, first_active_at
		 FROM billing_entitlements WHERE account_id = ?1`,
	)
		.bind(accountId)
		.first<{
			status: Entitlement["status"];
			period_end: number | null;
			ended_at: number | null;
			as_of: number;
			first_active_at: number | null;
		}>();
	if (!row || row.first_active_at === null) return null;
	const lapsedAt =
		row.period_end === null ? null : row.period_end + PERIOD_GRACE_MS;
	let endedAt: number;
	if (row.status === "ended") endedAt = row.ended_at ?? row.as_of;
	else if (lapsedAt !== null && lapsedAt <= now) endedAt = lapsedAt;
	else return null;
	return { endedAt, keptUntil: endedAt + ENDED_PLUS_GRACE_MS };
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
 * A Customer the provider holds under another address than the Account's (one made from a
 * checkout opened before the Account's address changed) is owed a sync, which billing's
 * sweep makes. Billing compares addresses without regard to case, as here, everywhere.
 */
export async function applyBillingEvent(
	env: Env,
	provider: Provider,
	{ accountId, state, asOf }: BillingEvent,
): Promise<void> {
	const active = state.status === "active";
	const paying = active && state.paying;
	const owed =
		state.customerEmail === null
			? []
			: [
					env.DB.prepare(
						`INSERT INTO billing_email_syncs (account_id, provider, next_try_at)
						 SELECT id, ?2, ?3 FROM auth_accounts WHERE id = ?1 AND lower(email) != lower(?4)
						 ON CONFLICT (account_id, provider) DO UPDATE
						   SET next_try_at = MIN(next_try_at, excluded.next_try_at)`,
					).bind(accountId, provider, asOf, state.customerEmail),
				];
	const [written] = await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, period_end,
			   cancel_at_period_end, provider, provider_subscription_id, first_active_at, as_of, ended_at)
			 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?11 FROM auth_accounts WHERE id = ?1
			 ON CONFLICT (account_id) DO UPDATE SET
			   plan = excluded.plan, status = excluded.status, period_end = excluded.period_end,
			   cancel_at_period_end = excluded.cancel_at_period_end,
			   provider = excluded.provider,
			   provider_subscription_id = excluded.provider_subscription_id,
			   as_of = excluded.as_of,
			   ended_at = CASE
			     WHEN excluded.status = 'active' THEN NULL
			     WHEN billing_entitlements.first_active_at IS NOT NULL THEN COALESCE(billing_entitlements.ended_at, excluded.as_of)
			     ELSE billing_entitlements.ended_at
			   END,
			   ended_notified_at = CASE WHEN excluded.status = 'active' THEN NULL ELSE billing_entitlements.ended_notified_at END,
			   final_notified_at = CASE WHEN excluded.status = 'active' THEN NULL ELSE billing_entitlements.final_notified_at END,
			   switch_notified_at = CASE WHEN excluded.provider != billing_entitlements.provider THEN NULL ELSE billing_entitlements.switch_notified_at END,
			   switch_final_notified_at = CASE WHEN excluded.provider != billing_entitlements.provider THEN NULL ELSE billing_entitlements.switch_final_notified_at END
			 WHERE excluded.as_of >= billing_entitlements.as_of
			   AND (
			     excluded.provider = billing_entitlements.provider
			     OR (
			       excluded.status = 'active'
			       AND (
			         billing_entitlements.status != 'active'
			         OR (billing_entitlements.period_end IS NOT NULL
			             AND billing_entitlements.period_end + ?10 <= excluded.as_of)
			       )
			     )
			   )`,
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
			PERIOD_GRACE_MS,
			null,
		),
		env.DB.prepare(
			`UPDATE billing_entitlements SET first_active_at = ?2
			 WHERE account_id = ?1 AND ?3 AND (first_active_at IS NULL OR first_active_at > ?2)`,
		).bind(accountId, asOf, paying ? 1 : 0),
		...owed,
	]);
	if (active && written?.meta.changes === 0) {
		const account = await env.DB.prepare(
			"SELECT 1 FROM auth_accounts WHERE id = ?1",
		)
			.bind(accountId)
			.first();
		// Someone is paying for an Account Speeedy no longer has: the owner must refund it. The
		// provider's subscription ID finds the payment, and no address is kept.
		if (!account) {
			console.error("billing: paid subscription has no Account", {
				provider,
				subscription: state.subscriptionId,
			});
			await raiseAlert(
				env,
				{
					kind: "no_account",
					provider,
					ref: state.subscriptionId ?? accountId,
					accountId: null,
				},
				clock.now(),
			);
		}
	}
}

/**
 * Notes that the Account is opening a checkout, so auth's sweep leaves it to billing's. Any
 * checkout it had open is forgotten: the new one replaces it.
 */
export async function recordCheckout(
	env: Env,
	accountId: string,
	provider: Provider,
	now: number,
): Promise<void> {
	await env.DB.prepare(
		`INSERT INTO billing_customers (account_id, provider, checkout_at) VALUES (?1, ?2, ?3)
		 ON CONFLICT (account_id) DO UPDATE SET provider = ?2, checkout_at = ?3,
		   checkout_url = NULL, checkout_expires_at = NULL, checkout_launch = NULL`,
	)
		.bind(accountId, provider, now)
		.run();
}

/**
 * Keeps the checkout just opened, so the Account's next click gets it again. It is offered
 * until `offerUntil`, and never past the checkout's hold. It is kept only while the Account
 * still has `email`, the address the checkout was opened with: an email change meanwhile has
 * forgotten it on purpose. The address itself is not kept.
 */
export async function rememberCheckout(
	env: Env,
	accountId: string,
	checkoutAt: number,
	checkout: { url: string; offerUntil: number; launch: boolean; email: string },
): Promise<void> {
	await env.DB.prepare(
		`UPDATE billing_customers SET checkout_url = ?3, checkout_expires_at = ?4,
		   checkout_launch = ?5
		 WHERE account_id = ?1 AND checkout_at = ?2
		   AND EXISTS (SELECT 1 FROM auth_accounts WHERE id = ?1 AND lower(email) = lower(?6))`,
	)
		.bind(
			accountId,
			checkoutAt,
			checkout.url,
			checkout.offerUntil,
			checkout.launch ? 1 : 0,
			checkout.email,
		)
		.run();
}

/**
 * The checkout `rememberCheckout` kept for the Account, if it is still offered now with this
 * provider and offer.
 */
export async function rememberedCheckout(
	env: Env,
	accountId: string,
	provider: Provider,
	launch: boolean,
	now: number,
): Promise<string | null> {
	const row = await env.DB.prepare(
		`SELECT checkout_url FROM billing_customers
		 WHERE account_id = ?1 AND provider = ?2 AND checkout_launch = ?3
		   AND checkout_expires_at > ?4`,
	)
		.bind(accountId, provider, launch ? 1 : 0, now)
		.first<{ checkout_url: string | null }>();
	return row?.checkout_url ?? null;
}

/** Whether the Account has ever had Plus running: it has paid. */
export async function hasPaid(env: Env, accountId: string): Promise<boolean> {
	const row = await env.DB.prepare(
		`SELECT 1 FROM auth_accounts a WHERE id = ?1 AND
		 (plus_cleared_at IS NOT NULL OR EXISTS (
		   SELECT 1 FROM billing_entitlements WHERE account_id = a.id AND first_active_at IS NOT NULL
		 ))`,
	)
		.bind(accountId)
		.first();
	return row !== null;
}
