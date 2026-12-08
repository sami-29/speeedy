-- Billing follow-ups (ticket 101). Times are milliseconds since the epoch.

-- The Account's open checkout, so another click gets the same one instead of a new checkout:
-- its URL, when it stops being offered (capped at the 7-day hold), and whether it carries the
-- launch price. Cleared when a new checkout is opened or the Account's email address changes.
ALTER TABLE billing_customers ADD COLUMN checkout_url TEXT;
ALTER TABLE billing_customers ADD COLUMN checkout_expires_at INTEGER;
ALTER TABLE billing_customers ADD COLUMN checkout_launch INTEGER;

-- When billing's sweep may next look at a row. The sweep sets it before asking the provider,
-- so a row that fails, or that it keeps, goes behind the rows it has not looked at yet.
-- NULL: never looked at.
ALTER TABLE billing_customers ADD COLUMN next_check_at INTEGER;
ALTER TABLE billing_entitlements ADD COLUMN next_check_at INTEGER;
