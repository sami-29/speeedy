import type { NumberRange } from "../settings.ts";

/** The colour tints: 1.x's three, or none. */
export const TINTS = ["none", "peach", "mint", "parchment"] as const;
export type Tint = (typeof TINTS)[number];

/**
 * Each tint's colour, as tint.css draws it. A Custom Theme's tint cap is worked out from these,
 * and a test holds them to the stylesheet.
 */
export const TINT_COLOURS: Readonly<Record<Exclude<Tint, "none">, string>> = {
	peach: "#ffa050",
	mint: "#50c88c",
	parchment: "#d2b96e",
};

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
