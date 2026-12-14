-- The Account's answer to the Sync consent screen (ticket 56 copy, ticket 54): asked once per
-- Account after the first checkout, so a second device does not ask again. 'on' lets Sync
-- store document text; 'off' is "Not now", or Sync turned off (which also wipes the server
-- copy). No row means the screen has not been answered. Only the answer and its time are kept.
CREATE TABLE sync_consent (
	account_id TEXT PRIMARY KEY REFERENCES auth_accounts (id) ON DELETE CASCADE,
	consent TEXT NOT NULL CHECK (consent IN ('on', 'off')),
	changed_at INTEGER NOT NULL
);
