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
