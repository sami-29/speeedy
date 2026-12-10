-- Sync server tables in EU D1 (ADR 0004, ticket 53). Every table cascades on Account delete.

-- Per-Account sync state: generation changes on wipe, counter is the monotonic cursor seq,
-- and used_bytes meters live document text objects in R2 (1 GB cap for Plus).
CREATE TABLE sync_accounts (
	account_id TEXT PRIMARY KEY REFERENCES auth_accounts (id) ON DELETE CASCADE,
	generation TEXT NOT NULL,
	counter INTEGER NOT NULL DEFAULT 0,
	used_bytes INTEGER NOT NULL DEFAULT 0
);

-- Document metadata. Text lives in R2 at `sync/<account_id>/<id>.json`.
-- `status = 'pending'` until the R2 upload succeeds and the 1 GB meter conditionally commits.
CREATE TABLE sync_documents (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	id TEXT NOT NULL,
	content_hash TEXT NOT NULL,
	language TEXT NOT NULL,
	title TEXT NOT NULL,
	title_changed_at INTEGER NOT NULL DEFAULT 0,
	language_override TEXT,
	language_override_changed_at INTEGER NOT NULL DEFAULT 0,
	pos_block INTEGER NOT NULL DEFAULT 0,
	pos_offset INTEGER NOT NULL DEFAULT 0,
	progress REAL NOT NULL DEFAULT 0,
	position_changed_at INTEGER NOT NULL DEFAULT 0,
	byte_size INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL CHECK (status IN ('pending', 'live')),
	announced_at INTEGER NOT NULL,
	seq INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (account_id, id)
);

CREATE INDEX idx_sync_documents_hash ON sync_documents (account_id, content_hash);
CREATE INDEX idx_sync_documents_seq ON sync_documents (account_id, seq);
CREATE INDEX idx_sync_documents_pending ON sync_documents (status, announced_at);

-- Tombstones: kept for the life of the Account. A tombstone deletes a document only when it
-- names the same content_hash, not just the same id (ticket 52 gate).
CREATE TABLE sync_tombstones (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	id TEXT NOT NULL,
	content_hash TEXT NOT NULL,
	deleted_at INTEGER NOT NULL,
	seq INTEGER NOT NULL,
	PRIMARY KEY (account_id, id)
);

CREATE INDEX idx_sync_tombstones_seq ON sync_tombstones (account_id, seq);

CREATE TABLE sync_sessions (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	id TEXT NOT NULL,
	document_id TEXT,
	date TEXT NOT NULL,
	started_at INTEGER NOT NULL,
	active_ms REAL NOT NULL,
	words_read INTEGER NOT NULL,
	wpm REAL NOT NULL,
	finished INTEGER NOT NULL DEFAULT 0,
	language TEXT,
	seq INTEGER NOT NULL,
	PRIMARY KEY (account_id, id)
);

CREATE INDEX idx_sync_sessions_seq ON sync_sessions (account_id, seq);

CREATE TABLE sync_settings (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	key TEXT NOT NULL,
	value_json TEXT NOT NULL,
	changed_at INTEGER NOT NULL,
	seq INTEGER NOT NULL,
	PRIMARY KEY (account_id, key)
);

CREATE INDEX idx_sync_settings_seq ON sync_settings (account_id, seq);

CREATE TABLE sync_daily_goals (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	id TEXT NOT NULL,
	minutes INTEGER NOT NULL,
	effective_date TEXT NOT NULL,
	changed_at INTEGER NOT NULL,
	seq INTEGER NOT NULL,
	PRIMARY KEY (account_id, id)
);

CREATE INDEX idx_sync_daily_goals_seq ON sync_daily_goals (account_id, seq);

CREATE TABLE sync_training_results (
	account_id TEXT NOT NULL REFERENCES auth_accounts (id) ON DELETE CASCADE,
	id TEXT NOT NULL,
	kind TEXT NOT NULL,
	completed_at INTEGER NOT NULL,
	scores_json TEXT NOT NULL,
	seq INTEGER NOT NULL,
	PRIMARY KEY (account_id, id)
);

CREATE INDEX idx_sync_training_results_seq ON sync_training_results (account_id, seq);
