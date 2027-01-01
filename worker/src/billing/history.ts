/** A checkout alone does not grant Plus. Older Workers left ended_at
 * empty for trials, so an existing Sync generation is also evidence. */
export const HAD_PLUS = `(b.status = 'active' OR b.ended_at IS NOT NULL OR b.first_active_at IS NOT NULL
	OR EXISTS (SELECT 1 FROM sync_accounts s WHERE s.account_id = b.account_id))`;
