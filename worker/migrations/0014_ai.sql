-- The AI service (ticket 116): one row per AI action an Account asked for, and the global
-- monthly budget. No text, answer or model output is ever stored: only what was asked for,
-- when, and how it ended.
--
-- `state` is `pending` while the model is working, `used` when the reader got what they
-- asked for, and `refunded` when it failed after something was sent (it still counts toward
-- the five-minute burst limit, since the model may have cost money, and an Account gets at
-- most its monthly limit of them in a period). A `pending` row whose
-- `lease_until` has passed belongs to a request that died: it counts as nothing, so a crash
-- gives the action and the slot back by itself. `period_key` is the month Voice Hours use
-- (ticket 101). Rows go with the Account via ON DELETE CASCADE, and the daily job clears
-- every row older than 90 days.
CREATE TABLE ai_actions (
	id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	kind TEXT NOT NULL CHECK (kind IN ('quiz', 'reminder')),
	period_key TEXT NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('pending', 'used', 'refunded')),
	created_at INTEGER NOT NULL,
	lease_until INTEGER NOT NULL
);
CREATE INDEX ai_actions_by_account ON ai_actions (account_id, created_at);
CREATE INDEX ai_actions_by_created ON ai_actions (created_at);

-- Global AI spending per calendar month (`YYYY-MM`), in whole millionths of a US dollar so
-- sums never drift. The owner is emailed once each at 50%, 80% and 100% (AI paused).
CREATE TABLE ai_global_budget (
	month TEXT PRIMARY KEY,
	used_microdollars INTEGER NOT NULL DEFAULT 0 CHECK (used_microdollars >= 0),
	notified_50_at INTEGER,
	notified_80_at INTEGER,
	notified_100_at INTEGER
);
