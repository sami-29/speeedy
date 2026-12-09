-- R2 prefixes queued for deletion after an Account (or its server copy) is deleted from D1
-- (ticket 50). `waitUntil` purges the prefix right after D1 commits; any failure or timeout
-- is finished by the daily cron (ticket 51).
CREATE TABLE pending_r2_erasures (
	prefix TEXT PRIMARY KEY,
	created_at INTEGER NOT NULL
);
