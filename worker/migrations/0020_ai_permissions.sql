-- Per-Account, per-feature permission to send passages to the AI service (ticket 160).
-- Stores only the Account, feature kind, current state ('granted' or 'withdrawn'), when it
-- changed, and the notice version the reader agreed to — never any passage or answer.
-- Rows go with the Account via ON DELETE CASCADE.
CREATE TABLE ai_permissions (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	kind TEXT NOT NULL CHECK (kind IN ('quiz', 'reminder')),
	state TEXT NOT NULL CHECK (state IN ('granted', 'withdrawn')),
	notice_version TEXT NOT NULL,
	changed_at INTEGER NOT NULL,
	revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
	PRIMARY KEY (account_id, kind)
);
