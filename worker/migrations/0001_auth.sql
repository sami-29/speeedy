-- The auth module's tables (ticket 46). Times are milliseconds since the epoch.

-- An Account is one verified email address. It exists only for Plus.
CREATE TABLE auth_accounts (
	id TEXT PRIMARY KEY,
	email TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL
);

-- One row per email address that asked for a code, keyed by a secret-keyed hash of the
-- address, never the address itself. The code is stored only as a keyed hash and is cleared
-- when it is used, killed or replaced. The counters enforce 3 codes per 15 minutes and 10 a
-- day; a row whose day has passed is deleted.
CREATE TABLE auth_codes (
	email_key TEXT PRIMARY KEY,
	code_hash TEXT,
	expires_at INTEGER,
	tries INTEGER NOT NULL DEFAULT 0,
	window_start INTEGER NOT NULL,
	window_count INTEGER NOT NULL,
	day_start INTEGER NOT NULL,
	day_count INTEGER NOT NULL
);

-- A signed-in device. The id is the SHA-256 of the cookie's token, so the table cannot sign
-- anyone in. No IP address and no user agent.
CREATE TABLE auth_sessions (
	id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL,
	last_used_at INTEGER NOT NULL,
	surface TEXT NOT NULL CHECK (surface IN ('web', 'pwa', 'twa', 'share-link'))
);

CREATE INDEX auth_sessions_account ON auth_sessions (account_id);
