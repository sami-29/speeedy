-- Server Voice metering and global monthly budget (ticket 58).
-- `period_key` is the subscription billing period (`sub:<period_end>`), falling back to the
-- calendar month (`cal:YYYY-MM`). Rows go with the Account via ON DELETE CASCADE.
-- `in_flight_expires_at` prevents a crashed isolate from permanently locking an Account out.
CREATE TABLE voice_usage (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	period_key TEXT NOT NULL,
	used_seconds REAL NOT NULL DEFAULT 0,
	in_flight INTEGER NOT NULL DEFAULT 0,
	in_flight_expires_at INTEGER NOT NULL DEFAULT 0,
	window_start INTEGER NOT NULL DEFAULT 0,
	window_seconds REAL NOT NULL DEFAULT 0,
	PRIMARY KEY (account_id, period_key)
);

-- Global monthly Server Voice budget (calendar month `YYYY-MM`, default 600 hours = 2,160,000 s).
-- Author alert emails fire once each at 50%, 80%, and 100% (pause).
-- `last_warmed_at` enforces a 60 s global cooldown on `/api/voice/warm`.
CREATE TABLE voice_global_budget (
	month TEXT PRIMARY KEY,
	used_seconds REAL NOT NULL DEFAULT 0,
	last_warmed_at INTEGER,
	notified_50_at INTEGER,
	notified_80_at INTEGER,
	notified_100_at INTEGER
);
