-- A text's own speed (Text Speed) and when it changed (ticket 143). No 0014: that number belongs to Quiz me's migration, and D1 applies files in name order, so the gap is harmless.
-- NULL with a change time of 0: never set, which the record leaves out. NULL with a later
-- time: cleared, so the text follows the Usual Speed again.
ALTER TABLE sync_documents ADD COLUMN wpm INTEGER;
ALTER TABLE sync_documents ADD COLUMN wpm_changed_at INTEGER NOT NULL DEFAULT 0;
