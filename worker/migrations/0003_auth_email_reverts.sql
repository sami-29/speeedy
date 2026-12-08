-- The link in the notice an Account's old address gets when the Account moves to a new one
-- (issue 104). For 7 days it puts the Account back on `old_email` and ends every Sign-in, so
-- a stolen Sign-in cannot keep an Account it moved. The id is a keyed hash of the link's
-- token, so the table cannot undo anything. A row goes when it is used, when an older link
-- of the same Account is used, or when it expires (auth.sweepAuth).
CREATE TABLE auth_email_reverts (
	id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	old_email TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);

CREATE INDEX auth_email_reverts_account ON auth_email_reverts (account_id);
CREATE INDEX auth_email_reverts_expires ON auth_email_reverts (expires_at);
