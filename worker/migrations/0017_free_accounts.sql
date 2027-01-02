-- Keep only the fact of a successful use after ai_actions is pruned at 90 days.
-- A reservation, a crash or a refund is not a use. Apply 0014 first.
ALTER TABLE auth_accounts ADD COLUMN used_ai INTEGER NOT NULL DEFAULT 0;
UPDATE auth_accounts SET used_ai = 1
WHERE EXISTS (SELECT 1 FROM ai_actions WHERE account_id = auth_accounts.id AND state = 'used');

CREATE TRIGGER ai_action_used AFTER UPDATE OF state ON ai_actions
WHEN NEW.state = 'used'
BEGIN
	UPDATE auth_accounts SET used_ai = 1 WHERE id = NEW.account_id AND used_ai = 0;
END;

CREATE TRIGGER ai_action_inserted_used AFTER INSERT ON ai_actions
WHEN NEW.state = 'used'
BEGIN
	UPDATE auth_accounts SET used_ai = 1 WHERE id = NEW.account_id AND used_ai = 0;
END;

-- A Sign-in can disappear on sign-out, email change or expiry. Save the latest
-- use on the Account in the same write, including writes by the previous Worker.
-- When there is no surviving Sign-in to date an existing Account, give it a
-- full year from migration instead of treating a missing time as inactivity.
ALTER TABLE auth_accounts ADD COLUMN last_sign_in_at INTEGER;
-- After the billing rows go, remember that this Account already had Plus.
ALTER TABLE auth_accounts ADD COLUMN plus_cleared_at INTEGER;
UPDATE auth_accounts SET last_sign_in_at = COALESCE(
	(SELECT MAX(last_used_at) FROM auth_sessions WHERE account_id = auth_accounts.id),
	unixepoch() * 1000
);
CREATE INDEX auth_accounts_last_sign_in ON auth_accounts (last_sign_in_at);
CREATE INDEX auth_accounts_unused ON auth_accounts (created_at) WHERE used_ai = 0 AND plus_cleared_at IS NULL;

CREATE TRIGGER sign_in_created AFTER INSERT ON auth_sessions
BEGIN
	UPDATE auth_accounts SET last_sign_in_at = NEW.last_used_at
	WHERE id = NEW.account_id AND (last_sign_in_at IS NULL OR last_sign_in_at < NEW.last_used_at);
END;

CREATE TRIGGER sign_in_used AFTER UPDATE OF last_used_at ON auth_sessions
BEGIN
	UPDATE auth_accounts SET last_sign_in_at = NEW.last_used_at
	WHERE id = NEW.account_id AND (last_sign_in_at IS NULL OR last_sign_in_at < NEW.last_used_at);
END;
