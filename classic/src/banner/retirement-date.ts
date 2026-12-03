export const RETIREMENT_DATE_FLAG = "SPEEEDY_CLASSIC_RETIREMENT_DATE";
export const RETIREMENT_DATE_META = "classic-retirement-date";

/** The flag is a calendar date in YYYY-MM-DD format. */
export function validRetirementDate(value: string | undefined): string {
	if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
	const date = new Date(value);
	return Number.isFinite(date.getTime()) &&
		date.toISOString().slice(0, 10) === value
		? value
		: "";
}
