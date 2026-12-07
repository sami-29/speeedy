-- The billing module's tables (ticket 48). Times are milliseconds since the epoch.

-- The Plus entitlement: one row per Account the provider has told Speeedy about, and the only
-- billing state other modules read (billing.entitlementOf). It mirrors what the provider
-- last said; `as_of` is when that was read, so an older read never overwrites a newer one.
-- `first_active_at` is set the first time Plus is seen running: the Account has paid.
CREATE TABLE billing_entitlements (
	account_id TEXT PRIMARY KEY REFERENCES auth_accounts (id) ON DELETE CASCADE,
	plan TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('active', 'ended')),
	period_end INTEGER,
	cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
	provider TEXT NOT NULL CHECK (provider IN ('polar', 'stripe')),
	provider_subscription_id TEXT,
	first_active_at INTEGER,
	as_of INTEGER NOT NULL
);
