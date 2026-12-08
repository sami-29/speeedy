-- Provider email syncs still owed (issue 106). Times are milliseconds since the epoch.

-- An Account whose provider's Customer may still hold another email address: written when the
-- Account's address changes, or when a provider reports its Customer under another address,
-- and deleted once the provider has taken the Account's address. No address is kept here: a
-- try sends whatever the Account's address is then. Billing's sweep tries each row again from
-- `next_try_at`.
CREATE TABLE billing_email_syncs (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	provider TEXT NOT NULL CHECK (provider IN ('polar', 'stripe')),
	next_try_at INTEGER NOT NULL,
	PRIMARY KEY (account_id, provider)
);

CREATE INDEX billing_email_syncs_next_try ON billing_email_syncs (next_try_at);
