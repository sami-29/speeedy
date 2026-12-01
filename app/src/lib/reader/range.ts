/** A number setting's range, its step in the panel and the decimals it keeps. */
export type NumberRange = {
	min: number;
	max: number;
	step: number;
	decimals: number;
};

/** `value` rounded to the range's decimals and held between its ends. NaN is its minimum. */
export function clampRange(range: NumberRange, value: number): number {
	if (Number.isNaN(value)) return range.min;
	const scale = 10 ** range.decimals;
	const rounded = Math.round(value * scale) / scale;
	return Math.min(Math.max(rounded, range.min), range.max);
}
