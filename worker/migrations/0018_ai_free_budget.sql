-- Track free-plan AI spending separately within the monthly global budget (ticket 159),
-- so free use takes at most half of the budget and pauses while Plus carries on.
-- Apply 0014 first.
ALTER TABLE ai_global_budget
ADD COLUMN free_used_microdollars INTEGER NOT NULL DEFAULT 0 CHECK (free_used_microdollars >= 0);
