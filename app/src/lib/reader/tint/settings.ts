import type { NumberRange } from "../settings.ts";

/** The colour tints: 1.x's three, or none. */
export const TINTS = ["none", "peach", "mint", "parchment"] as const;
export type Tint = (typeof TINTS)[number];

export type TintSettings = {
	/** The colour tint behind the reading text. */
	tint: Tint;
	/** How strong the tint is, as a percentage of the strongest the theme allows. */
	tintIntensity: number;
};

export const TINT_INTENSITY_RANGE: NumberRange = {
	min: 10,
	max: 100,
	step: 10,
	decimals: 0,
};

export const DEFAULT_TINT_SETTINGS: TintSettings = {
	tint: "none",
	tintIntensity: 60,
};
