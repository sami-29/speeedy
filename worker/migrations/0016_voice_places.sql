-- One row per Server Voice request holding one of the Account's places (ticket 121). Each
-- row has its own expiry, so a settle that lands late deletes only its own row and cannot free
-- a newer request's place, and one leaked place expires on its own while the reader keeps
-- listening. No 0014: that number belongs to Quiz me's migration.
-- Rows go with the Account via ON DELETE CASCADE; the daily cron clears expired ones.
-- `voice_usage.in_flight` and `in_flight_expires_at` stay, unused, so the Worker deployed
-- before this one keeps working against this schema until it is replaced.
CREATE TABLE voice_places (
	id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	expires_at INTEGER NOT NULL
);
CREATE INDEX voice_places_account ON voice_places (account_id, expires_at);
CREATE INDEX voice_places_expiry ON voice_places (expires_at);

-- Seconds of the global budget an Account's timed-out requests kept (security M1), counted
-- from its first timeout for a day. A timeout gives the Account its reservation back, so
-- without this one Account could spend everyone's budget for free. Past the allowance in
-- voice.ts, its requests are refused until the day is over. Goes with the Account; the daily
-- cron clears rows whose day is over.
CREATE TABLE voice_timeouts (
	account_id TEXT PRIMARY KEY REFERENCES auth_accounts (id) ON DELETE CASCADE,
	window_start INTEGER NOT NULL,
	seconds REAL NOT NULL DEFAULT 0
);
CREATE INDEX voice_timeouts_window ON voice_timeouts (window_start);
