-- The auth module's tables (ticket 46). Times are milliseconds since the epoch.

-- An Account is one verified email address. It exists only for Plus. `adult_at` is when
-- its owner ticked "I am 18 or older", which buying Plus requires.
CREATE TABLE auth_accounts (
	id TEXT PRIMARY KEY,
	email TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL,
	adult_at INTEGER
);

-- One row per email address that asked for a code, keyed by a secret-keyed hash of the
-- address, never the address itself. The code is stored only as a keyed hash and is cleared
-- when it is used, killed or replaced. The times of the last three codes enforce 3 in any 15
-- minutes, and the day counter 10 a day; a row whose day has passed is deleted.
-- Rows that only count sends share the table and keep no code: one per mailbox (a keyed hash
-- of the address with any +tag removed, and at Gmail its dots too, one row for sign-in and one
-- for email change, issue 97), one per Account's email changes, and one per Account and new
-- address.
-- (This comment was brought up to date after the migration ran; comments change no schema.)
CREATE TABLE auth_codes (
	email_key TEXT PRIMARY KEY,
	code_hash TEXT,
	expires_at INTEGER,
	tries INTEGER NOT NULL DEFAULT 0,
	-- Whether the latest try was the code: set by the same statement that claims the try.
	last_try_matched INTEGER NOT NULL DEFAULT 0,
	sent_1 INTEGER NOT NULL,
	sent_2 INTEGER,
	sent_3 INTEGER,
	day_start INTEGER NOT NULL,
	day_count INTEGER NOT NULL
);

-- One Sign-in: a browser or app signed in to an Account. The id is the SHA-256 of the
-- cookie's token, so the table cannot sign anyone in. No IP address and no user agent.
CREATE TABLE auth_sessions (
	id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL,
	last_used_at INTEGER NOT NULL,
	surface TEXT NOT NULL CHECK (surface IN ('web', 'pwa', 'twa', 'share-link'))
);

CREATE INDEX auth_sessions_account ON auth_sessions (account_id);

-- The retention sweep's lookups (auth.sweepAuth).
CREATE INDEX auth_accounts_created ON auth_accounts (created_at);
CREATE INDEX auth_codes_expires ON auth_codes (expires_at);
CREATE INDEX auth_codes_day ON auth_codes (day_start);
CREATE INDEX auth_sessions_last_used ON auth_sessions (last_used_at);
