/** A date key ("2026-12-01") as a medium local date. */
export function dayLabel(key: string): string {
	const [year, month, day] = key.split("-").map(Number) as [
		number,
		number,
		number,
	];
	return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
		new Date(year, month - 1, day),
	);
}
