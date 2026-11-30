import type { OrpFocus } from "@speeedy/engine";
import type { NumberRange } from "../settings.ts";

/**
 * The Display and Words settings: how the words look. None of them reaches the Engine, so
 * none changes the Timeline (`test/display-settings.test.ts` holds that). Words per flash is
 * the one Words setting that does, and it lives with the reading settings.
 */
export type DisplaySettings = {
	/** The face the text is read in. "theme" keeps the theme's own. */
	fontFamily: FontFamily;
	/** OpenDyslexic with wider spacing, in place of the chosen face. */
	dyslexiaFont: boolean;
	/** The text's size, as a percentage of the usual one. */
	textSize: number;
	fontWeight: number;
	/** Extra space between letters, in em. */
	letterSpacing: number;
	/** How far the pivot letter and its line sit from the axis, in % of the stage's width. */
	pivotOffset: number;
	/** Colour the pivot letter. */
	orpMark: boolean;
	/** The pivot's colour as `#rrggbb`, or empty for the theme's. */
	orpColour: string;
	/** Marks above and below the pivot letter. */
	orpGuides: boolean;
	/** Leave a word's closing punctuation off the screen. */
	hidePunctuation: boolean;
	/** Bold the first letters of each word. */
	bionic: boolean;
	/** Where in the word the pivot letter is taken. */
	focusPosition: OrpFocus;
	/** Faint words before and after the one on screen. */
	peripheral: boolean;
	/** How many of them on each side. */
	peripheralCount: number;
	colourQuotes: boolean;
	/** `#rrggbb`, or empty for the theme's. */
	quoteColour: string;
	colourAsides: boolean;
	/** `#rrggbb`, or empty for the theme's. */
	asideColour: string;
};

export const FONT_FAMILIES = [
	"theme",
	"jetbrains-mono",
	"fira-mono",
	"source-code-pro",
	"inconsolata",
	"ibm-plex-mono",
] as const;
export type FontFamily = (typeof FONT_FAMILIES)[number];

export const FOCUS_POSITIONS = [
	"early",
	"balanced",
	"late",
] as const satisfies readonly OrpFocus[];

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
	fontFamily: "theme",
	dyslexiaFont: false,
	textSize: 100,
	fontWeight: 600,
	letterSpacing: 0,
	pivotOffset: 0,
	orpMark: true,
	orpColour: "",
	orpGuides: false,
	hidePunctuation: false,
	bionic: false,
	focusPosition: "balanced",
	peripheral: false,
	peripheralCount: 1,
	colourQuotes: false,
	quoteColour: "",
	colourAsides: false,
	asideColour: "",
};

export const TEXT_SIZE_RANGE: NumberRange = {
	min: 50,
	max: 250,
	step: 10,
	decimals: 0,
};
export const FONT_WEIGHT_RANGE: NumberRange = {
	min: 300,
	max: 800,
	step: 100,
	decimals: 0,
};
export const LETTER_SPACING_RANGE: NumberRange = {
	min: 0,
	max: 0.5,
	step: 0.01,
	decimals: 2,
};
export const PIVOT_OFFSET_RANGE: NumberRange = {
	min: -30,
	max: 30,
	step: 1,
	decimals: 0,
};
export const PERIPHERAL_COUNT_RANGE: NumberRange = {
	min: 1,
	max: 3,
	step: 1,
	decimals: 0,
};

/** The settings that shape any reading text: the modes that show running text use these. */
export const TEXT_SETTING_IDS = [
	"fontFamily",
	"dyslexiaFont",
	"textSize",
	"letterSpacing",
] as const satisfies readonly (keyof DisplaySettings)[];

/** Every Display and Words setting: the mode that shows one flash at a time uses them all. */
export const DISPLAY_SETTING_IDS = Object.keys(
	DEFAULT_DISPLAY_SETTINGS,
) as (keyof DisplaySettings)[];

/** What is sound in a stored value; the rest is left out. */
export function displaySettingsFrom(
	_value: Record<string, unknown>,
): Partial<DisplaySettings> {
	return {};
}

/** The CSS custom properties the reading surfaces draw their text with. */
export function textStyle(_settings: DisplaySettings): Record<string, string> {
	return {};
}
