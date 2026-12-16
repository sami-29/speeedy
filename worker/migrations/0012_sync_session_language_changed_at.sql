-- When deleting a document last rewrote its Session's language (ticket 114). The merge keeps
-- the latest rewrite over a copy from before the delete; NULL for a Session never rewritten,
-- which merges as before.
ALTER TABLE sync_sessions ADD COLUMN language_changed_at INTEGER;
