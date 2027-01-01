-- A trial gives Sync and keeps the free Account after cleanup, but it is
-- not proof of payment for the launch offer. Existing Workers omit this column.
ALTER TABLE auth_accounts ADD COLUMN trial_cleared_at INTEGER;
