-- Plus lifecycle tracking columns on billing_entitlements (ticket 51). Times are epoch ms.
-- `ended_at` is set when Plus transitions to `ended` and cleared if the reader resubscribes
-- within the 30-day grace window (preserving the Account and its server copy).
ALTER TABLE billing_entitlements ADD COLUMN ended_at INTEGER;
ALTER TABLE billing_entitlements ADD COLUMN ended_notified_at INTEGER;
ALTER TABLE billing_entitlements ADD COLUMN final_notified_at INTEGER;
ALTER TABLE billing_entitlements ADD COLUMN switch_notified_at INTEGER;
ALTER TABLE billing_entitlements ADD COLUMN switch_final_notified_at INTEGER;
