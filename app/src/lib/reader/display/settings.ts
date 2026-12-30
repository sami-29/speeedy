import { isHexColour } from "@speeedy/contracts/custom-theme";
import type { OrpFocus } from "@speeedy/engine";
import { clampRange, type NumberRange } from "../range.ts";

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
	/** The weight of the word in RSVP. */
	fontWeight: number;
	/** Extra space between letters, in em. */
	letterSpacing: number;
	/** How far the pivot letter sits from the centre line, in % of the stage's width. */
	pivotOffset: number;
	/** Colour the ORP. */
	orpMark: boolean;
	/** The pivot's colour as `#rrggbb`, or empty for the theme's. */
	orpColour: string;
	/** Marks above and below the pivot letter. */
	orpGuides: boolean;
	/** Leave each word's closing punctuation off the screen. */
	hidePunctuation: boolean;
	/** Bold the first letters of each word. */
	bionic: boolean;
	/** Where in the word the pivot letter is taken (1.x's `bionicFocusPosition`). */
	focusPosition: OrpFocus;
	/** Fade each new word in, in a Theme that does (Speeedy). */
	fadeWords: boolean;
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

/** The monospace faces by their `@font-face` family names (`display.css`, `app.css`). */
export const FONT_NAMES: Record<Exclude<FontFamily, "theme">, string> = {
	"jetbrains-mono": "JetBrains Mono",
	"fira-mono": "Fira Mono",
	"source-code-pro": "Source Code Pro",
	inconsolata: "Inconsolata",
	"ibm-plex-mono": "IBM Plex Mono",
};
const DYSLEXIA_FONT = "OpenDyslexic";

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
	orpGuides: true,
	hidePunctuation: false,
	bionic: false,
	focusPosition: "balanced",
	fadeWords: true,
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

const SWITCHES = [
	"dyslexiaFont",
	"orpMark",
	"orpGuides",
	"hidePunctuation",
	"bionic",
	"fadeWords",
	"peripheral",
	"colourQuotes",
	"colourAsides",
] as const;

const NUMBERS = [
	["textSize", TEXT_SIZE_RANGE],
	["fontWeight", FONT_WEIGHT_RANGE],
	["letterSpacing", LETTER_SPACING_RANGE],
	["pivotOffset", PIVOT_OFFSET_RANGE],
	["peripheralCount", PERIPHERAL_COUNT_RANGE],
] as const;

const COLOURS = ["orpColour", "quoteColour", "asideColour"] as const;

/** What is sound in a stored value; the rest is left out. */
export function displaySettingsFrom(
	value: Record<string, unknown>,
): Partial<DisplaySettings> {
	const settings: Partial<DisplaySettings> = {};
	for (const key of SWITCHES) {
		const stored = value[key];
		if (typeof stored === "boolean") settings[key] = stored;
	}
	for (const [key, range] of NUMBERS) {
		const stored = value[key];
		if (typeof stored === "number" && Number.isFinite(stored)) {
			settings[key] = clampRange(range, stored);
		}
	}
	for (const key of COLOURS) {
		const stored = value[key];
		// Only a plain hex colour is kept: the value goes into a style.
		if (stored === "" || isHexColour(stored)) {
			settings[key] = stored.toLowerCase();
		}
	}
	const family = FONT_FAMILIES.find((entry) => entry === value.fontFamily);
	if (family) settings.fontFamily = family;
	const position = FOCUS_POSITIONS.find(
		(entry) => entry === value.focusPosition,
	);
	if (position) settings.focusPosition = position;
	return settings;
}

/** A monospace face runs wide: the word is set this much smaller, as in the Speeedy Theme. */
export const MONO_WORD_SCALE = 0.86;
const MONO_SCALE = String(MONO_WORD_SCALE);

/** 1.x's spacing with the dyslexia font: at least this much more between letters. */
const DYSLEXIA_SPACING = 0.08;

/**
 * The CSS custom properties the reading surfaces draw their text with. A property that is
 * left out keeps the surface's own value.
 */
export function textStyle(settings: DisplaySettings): Record<string, string> {
	const spacing = settings.dyslexiaFont
		? settings.letterSpacing + DYSLEXIA_SPACING
		: settings.letterSpacing;
	const style: Record<string, string> = {
		"--aid-size": String(settings.textSize / 100),
		"--aid-weight": String(settings.fontWeight),
		"--aid-spacing": `${Number(spacing.toFixed(2))}em`,
	};
	if (settings.dyslexiaFont) {
		style["--aid-font"] =
			`"${DYSLEXIA_FONT}", ui-sans-serif, system-ui, sans-serif`;
		style["--aid-word-spacing"] = "0.2em";
		style["--aid-line-height"] = "1.5";
	} else if (settings.fontFamily !== "theme") {
		style["--aid-font"] =
			`"${FONT_NAMES[settings.fontFamily]}", ui-monospace, monospace`;
		style["--word-scale"] = MONO_SCALE;
	}
	return style;
}
