import type { Provider } from "@speeedy/contracts";

/** What the owner must act on; `migrations/0006_billing_alerts.sql` says what each one asks. */
export type AlertKind =
	| "no_account"
	| "unplaced"
	| "unreadable"
	| "not_revoked"
	| "email_not_synced";

export interface Alert {
	kind: AlertKind;
	provider: Provider;
	/** What the owner looks up at the provider: a subscription, order or Account ID. */
	ref: string;
	/** The Account it is about, if it still exists. */
	accountId: string | null;
	/** The provider's HTTP status, when it refused a call. */
	status?: number;
}

/**
 * The statement that records an alert in D1 for the owner, or moves an open one's `last_at`.
 * Alerts live in D1, not in Workers Logs, which would keep readers' IPs (review S-H1); none
 * carries an address.
 */
export function alertStatement(
	env: Env,
	{ kind, provider, ref, accountId, status }: Alert,
	now: number,
): D1PreparedStatement {
	// An Account deleted meanwhile leaves the alert without one, instead of failing it.
	return env.DB.prepare(
		`INSERT INTO billing_alerts (kind, provider, ref, account_id, status, first_at, last_at)
		 VALUES (?1, ?2, ?3, (SELECT id FROM auth_accounts WHERE id = ?4), ?5, ?6, ?6)
		 ON CONFLICT (kind, provider, ref) DO UPDATE
		   SET last_at = excluded.last_at, status = excluded.status`,
	).bind(kind, provider, ref, accountId, status ?? null, now);
}

export async function raiseAlert(
	env: Env,
	alert: Alert,
	now: number,
): Promise<void> {
	await alertStatement(env, alert, now).run();
}
