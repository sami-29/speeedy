/** The first monthly reset after now, capped at the paid period end during renewal grace. */
export function monthlyPeriodKey(
	periodEnd: number | null,
	now: number,
): string {
	const today = new Date(now);
	if (periodEnd === null) return `cal:${today.toISOString().slice(0, 7)}`;
	if (periodEnd <= now) return `sub:${periodEnd}`;

	// Start from the original billing day each time so February never shifts March.
	const anchor = new Date(periodEnd);
	function resetIn(month: number) {
		const end = new Date(anchor);
		end.setUTCFullYear(today.getUTCFullYear(), month + 1, 0);
		end.setUTCDate(Math.min(anchor.getUTCDate(), end.getUTCDate()));
		return end.getTime();
	}

	const month = today.getUTCMonth();
	const reset = resetIn(month);
	return `sub:${reset > now ? reset : resetIn(month + 1)}`;
}

/** The monthly period an Account's metered use counts in now (Voice Hours, AI actions). */
export async function accountPeriodKey(
	env: Env,
	accountId: string,
	now: number,
): Promise<string> {
	const row = await env.DB.prepare(
		"SELECT period_end FROM billing_entitlements WHERE account_id = ?1 AND status = 'active' AND period_end IS NOT NULL",
	)
		.bind(accountId)
		.first<{ period_end: number }>();
	return monthlyPeriodKey(row?.period_end ?? null, now);
}

/** When a period from `monthlyPeriodKey` ends, or null when it has no end still to come. */
export function periodResetsAt(key: string, now: number): number | null {
	if (key.startsWith("cal:")) {
		const [year, month] = key.slice(4).split("-").map(Number);
		if (year === undefined || month === undefined) return null;
		return Date.UTC(year, month, 1);
	}
	const end = Number(key.slice(4));
	return Number.isFinite(end) && end > now ? end : null;
}
