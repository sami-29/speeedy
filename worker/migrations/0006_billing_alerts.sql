-- What billing needs the owner to act on (review S-H1). Times are milliseconds since the epoch.

-- Kept in D1 instead of Workers Logs, whose invocation logs keep each request's headers
-- (`cf-connecting-ip`) and its `cf` geo data, which the privacy policy says Speeedy never
-- stores. No address is kept here. The owner reads the table, acts at the provider, and
-- deletes the row:
--   no_account        a subscription is paid for an Account Speeedy no longer has: refund it
--   unplaced          a customer kept because of a subscription to a product not in PLANS
--   unreadable        a customer kept because the provider's list came in an unknown shape
--   not_revoked       a refunded or charged-back subscription the provider would not revoke
--   email_not_synced  the provider's Customer still has an older address (deleted on its own
--                     once a retry goes through)
-- A repeat of the same alert only moves `last_at`.
CREATE TABLE billing_alerts (
	kind TEXT NOT NULL CHECK (
		kind IN ('no_account', 'unplaced', 'unreadable', 'not_revoked', 'email_not_synced')
	),
	provider TEXT NOT NULL CHECK (provider IN ('polar', 'stripe')),
	-- What to look up at the provider: a subscription ID; an order ID for a dispute whose order
	-- could not be read; or the Account ID (unreadable, email_not_synced).
	ref TEXT NOT NULL,
	-- The Account it is about while it exists. NULL for no_account. The alert goes with the
	-- Account.
	account_id TEXT REFERENCES auth_accounts (id) ON DELETE CASCADE,
	-- The provider's HTTP status, when it refused a call.
	status INTEGER,
	first_at INTEGER NOT NULL,
	last_at INTEGER NOT NULL,
	PRIMARY KEY (kind, provider, ref)
);
