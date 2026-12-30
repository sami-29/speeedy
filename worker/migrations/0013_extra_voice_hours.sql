-- Voice Hours a month the owner gave this Account on top of its plan's (ticket 102). Set only
-- by the owner's SQL command in the owner's guide; no route writes it. It sits on the Account
-- row so that it goes when the Account is deleted and billing, which writes only
-- billing_entitlements, never overwrites it. It counts only while the Account has Plus.
ALTER TABLE auth_accounts ADD COLUMN extra_voice_hours REAL NOT NULL DEFAULT 0
	CHECK (typeof(extra_voice_hours) IN ('integer', 'real') AND extra_voice_hours BETWEEN 0 AND 200);
