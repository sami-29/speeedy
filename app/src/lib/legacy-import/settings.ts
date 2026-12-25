import { isHexColour } from "@speeedy/contracts/custom-theme";
import { BED_IDS, type BedId } from "../audio/beds.ts";
import { AUDIO_PREFS_KEY, clampPitch, clampVolume } from "../audio/prefs.ts";
import { isRecord, readJson, writeJson } from "../device-storage.ts";
import { nameFrom, PROFILE_PREFS_KEY, photoFrom } from "../profile/prefs.ts";
import { FOCUS_PREFS_KEY } from "../reader/focus.ts";
import { READER_PREFS_KEY, readerSettingsFrom } from "../reader/prefs.ts";
import type { ReaderSettings } from "../reader/settings.ts";
import { TINTS } from "../reader/tint/settings.ts";
import {
	APPEARANCE_STORAGE_KEY,
	APPEARANCES,
	type Appearance,
} from "../theme.ts";

/** The 1.x reader settings that have a 2.0 equivalent, by their 1.x name. */
export const CARRIED_FIELDS: readonly string[] = [
	"wpm",
	"chunkSize",
	"smartSpeed",
	"sentencePauseMultiplier",
	"paragraphPauseMultiplier",
	"commaAsPause",
	"contextPauseOnClose",
	"speedRampEnabled",
	"speedRampTarget",
	"rewindStep",
	"countdownEnabled",
	"fontFamily",
	"dyslexiaMode",
	"fontSize",
	"fontWeight",
	"letterSpacing",
	"pivotOffset",
	"highlightColor",
	"showOrpGuides",
	"hidePunctuationInDisplay",
	"bionicMode",
	"bionicFocusPosition",
	"peripheralContext",
	"peripheralContextCount",
	"colorizeQuotes",
	"quoteHighlightColor",
	"colorizeParens",
	"parenHighlightColor",
	"pauseView",
	"showProgress",
	"removeCitations",
	"clickSoundEnabled",
	"clickSoundPitch",
	"ambientNoise",
	"ambientVolume",
	"irlenMode",
	"irlenOpacity",
	"pomodoroReadMinutes",
	"pomodoroBreakMinutes",
	"pomodoroLongBreakMinutes",
	"pomodoroSessionsBeforeLongBreak",
	"focusModeEnabled",
	"theme",
];

/** The 1.x reader settings that do not carry over, each with the reason (see the parity list). */
export const NOT_CARRIED_FIELDS: Readonly<Record<string, string>> = {
	focusPosition:
		"Unused in 1.x: no control sets it and nothing reads it (dropped in the parity list, 2026-11-26).",
	tickerMode:
		"2.0 does not remember the Reading Mode: the reader opens in its default mode, and Ticker is picked from the mode switch.",
};

export type CarriedSettings = {
	/** Into `speeedy.reader`. */
	reader: Partial<ReaderSettings>;
	/** Into `speeedy.audio`. */
	audio: {
		beds?: BedId[];
		ambientVolume?: number;
		tick?: boolean;
		interfaceSounds?: boolean;
		tickPitch?: number;
	};
	/** Into `speeedy.focus`. */
	focusOnPlay?: boolean;
	/** Into `speeedy.appearance`. */
	appearance?: Appearance;
	/** Into `speeedy.profile`: the 1.x name and photo. Never the emoji avatar. */
	identity?: { name?: string; photo?: string };
};

export type CarriedProfile = {
	settings: CarriedSettings;
	/** A 1.x goal set in minutes, as a Daily Goal. A goal in words does not carry. */
	dailyGoalMinutes: number | undefined;
};

/** 1.x's own defaults. A value equal to one was never a choice, and 2.0 has its own. */
const LEGACY_FONT_SIZES = [48, 80];
const LEGACY_PIVOT_OFFSETS = [-10, -20];
const LEGACY_HIGHLIGHT = "#e63946";
const LEGACY_QUOTE = "#a8dadc";
const LEGACY_PAREN = "#457b9d";
/** 1.x's text size at its desktop default, which 2.0's 100 percent stands for. */
const LEGACY_BASE_FONT_SIZE = 80;
/** 1.x's strongest Irlen overlay. */
const LEGACY_MAX_IRLEN_OPACITY = 0.5;
const MAX_GOAL_MINUTES = 1440;

const FONT_IDS: Record<string, string> = {
	"JetBrains Mono": "jetbrains-mono",
	"Fira Mono": "fira-mono",
	"Source Code Pro": "source-code-pro",
	Inconsolata: "inconsolata",
	"IBM Plex Mono": "ibm-plex-mono",
};

const number = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;
const bool = (value: unknown): boolean | undefined =>
	typeof value === "boolean" ? value : undefined;
const colour = (value: unknown, legacyDefault: string): string | undefined =>
	isHexColour(value) && value.toLowerCase() !== legacyDefault
		? value.toLowerCase()
		: undefined;

/** 1.x setting name to 2.0 setting name, for the ones that move over as they are. */
const SAME_VALUE: readonly (readonly [string, string, "number" | "boolean"])[] =
	[
		["wpm", "wpm", "number"],
		["chunkSize", "chunkSize", "number"],
		["smartSpeed", "smartSpeed", "boolean"],
		["sentencePauseMultiplier", "sentencePause", "number"],
		["paragraphPauseMultiplier", "paragraphPause", "number"],
		["commaAsPause", "commaPause", "boolean"],
		["contextPauseOnClose", "asidePause", "boolean"],
		["speedRampEnabled", "speedRamp", "boolean"],
		["speedRampTarget", "rampTarget", "number"],
		["rewindStep", "rewindStep", "number"],
		["countdownEnabled", "countdown", "boolean"],
		["dyslexiaMode", "dyslexiaFont", "boolean"],
		["fontWeight", "fontWeight", "number"],
		["letterSpacing", "letterSpacing", "number"],
		["showOrpGuides", "orpGuides", "boolean"],
		["hidePunctuationInDisplay", "hidePunctuation", "boolean"],
		["bionicMode", "bionic", "boolean"],
		["peripheralContext", "peripheral", "boolean"],
		["peripheralContextCount", "peripheralCount", "number"],
		["colorizeQuotes", "colourQuotes", "boolean"],
		["colorizeParens", "colourAsides", "boolean"],
		["showProgress", "showProgress", "boolean"],
		["removeCitations", "removeCitations", "boolean"],
		["pomodoroReadMinutes", "pomodoroFocusMinutes", "number"],
		["pomodoroBreakMinutes", "pomodoroBreakMinutes", "number"],
		["pomodoroLongBreakMinutes", "pomodoroLongBreakMinutes", "number"],
		["pomodoroSessionsBeforeLongBreak", "pomodoroRounds", "number"],
	];

/** The words of a 1.x setting that 2.0 names the same, by 1.x name. */
const SAME_WORDS: readonly (readonly [string, string, readonly string[]])[] = [
	["bionicFocusPosition", "focusPosition", ["early", "balanced", "late"]],
	["pauseView", "pauseView", ["focus", "context", "fulltext"]],
];

function carryReader(
	settings: Record<string, unknown>,
): Partial<ReaderSettings> {
	const raw: Record<string, unknown> = {};
	for (const [from, to, kind] of SAME_VALUE) {
		const value =
			kind === "number" ? number(settings[from]) : bool(settings[from]);
		if (value !== undefined) raw[to] = value;
	}
	for (const [from, to, allowed] of SAME_WORDS) {
		const value = settings[from];
		if (typeof value === "string" && allowed.includes(value)) raw[to] = value;
	}
	const family =
		typeof settings.fontFamily === "string"
			? FONT_IDS[settings.fontFamily]
			: undefined;
	if (family) raw.fontFamily = family;

	const fontSize = number(settings.fontSize);
	if (
		fontSize !== undefined &&
		fontSize > 0 &&
		!LEGACY_FONT_SIZES.includes(fontSize)
	) {
		raw.textSize = Math.round((fontSize / LEGACY_BASE_FONT_SIZE) * 100);
	}
	// 1.x measured the offset against half the reading area, 2.0 against all of it.
	const pivot = number(settings.pivotOffset);
	if (pivot !== undefined && !LEGACY_PIVOT_OFFSETS.includes(pivot)) {
		raw.pivotOffset = pivot / 2;
	}
	const orp = colour(settings.highlightColor, LEGACY_HIGHLIGHT);
	if (orp) raw.orpColour = orp;
	const quote = colour(settings.quoteHighlightColor, LEGACY_QUOTE);
	if (quote) raw.quoteColour = quote;
	const aside = colour(settings.parenHighlightColor, LEGACY_PAREN);
	if (aside) raw.asideColour = aside;

	const tint = TINTS.find((each) => each === settings.irlenMode);
	if (tint && tint !== "none") {
		raw.tint = tint;
		const opacity = number(settings.irlenOpacity);
		if (opacity !== undefined) {
			raw.tintIntensity = (opacity / LEGACY_MAX_IRLEN_OPACITY) * 100;
		}
	}

	// 2.0's own validation holds each value to its range and rounds it to its step.
	const clean = readerSettingsFrom(raw);
	const carried: Record<string, unknown> = {};
	for (const key of Object.keys(raw)) {
		carried[key] = clean[key as keyof ReaderSettings];
	}
	return carried as Partial<ReaderSettings>;
}

function carryAudio(
	settings: Record<string, unknown>,
): CarriedSettings["audio"] {
	const audio: CarriedSettings["audio"] = {};
	// 1.x had one switch for its clicks and its tick.
	const sound = bool(settings.clickSoundEnabled);
	if (sound !== undefined) {
		audio.tick = sound;
		audio.interfaceSounds = sound;
	}
	const pitch = number(settings.clickSoundPitch);
	if (pitch !== undefined) audio.tickPitch = clampPitch(pitch);
	// 1.x played one noise colour at a time, or none.
	const bed = BED_IDS.find((each) => each === settings.ambientNoise);
	if (bed) audio.beds = [bed];
	else if (settings.ambientNoise === "none") audio.beds = [];
	const volume = number(settings.ambientVolume);
	if (volume !== undefined) audio.ambientVolume = clampVolume(volume);
	return audio;
}

/** 1.x named every new profile this; it was never the reader's choice. */
const LEGACY_DEFAULT_NAME = "Reader";

/** The 1.x name and photo. The emoji avatar is never read: 2.0 shows no emoji. */
function carryIdentity(
	profile: Record<string, unknown>,
): CarriedSettings["identity"] {
	const identity: NonNullable<CarriedSettings["identity"]> = {};
	const name = nameFrom(profile.displayName);
	if (name && name !== LEGACY_DEFAULT_NAME) identity.name = name;
	const photo = photoFrom(profile.avatarImage);
	if (photo) identity.photo = photo;
	return Object.keys(identity).length > 0 ? identity : undefined;
}

/**
 * What a 1.x profile carries into 2.0: every reader setting that has a 2.0 equivalent
 * (`CARRIED_FIELDS`, held to 2.0's ranges), the name and the photo, and a goal set in
 * minutes. Stats and Streaks are not read at all: they are worked out afresh from the
 * Sessions. The emoji avatar is left behind.
 */
export function carryLegacyProfile(profile: unknown): CarriedProfile {
	const empty: CarriedProfile = {
		settings: { reader: {}, audio: {} },
		dailyGoalMinutes: undefined,
	};
	if (!isRecord(profile)) return empty;
	const settings = isRecord(profile.settings) ? profile.settings : {};
	const carried: CarriedSettings = {
		reader: carryReader(settings),
		audio: carryAudio(settings),
	};
	const focus = bool(settings.focusModeEnabled);
	if (focus !== undefined) carried.focusOnPlay = focus;
	const theme = APPEARANCES.find((each) => each === settings.theme);
	if (theme) carried.appearance = theme;
	const identity = carryIdentity(profile);
	if (identity) carried.identity = identity;

	let dailyGoalMinutes: number | undefined;
	const goals = profile.goals;
	if (isRecord(goals) && goals.type === "minutes") {
		const target = number(goals.target);
		if (target !== undefined) {
			const minutes = Math.round(target);
			if (minutes >= 1 && minutes <= MAX_GOAL_MINUTES)
				dailyGoalMinutes = minutes;
		}
	}
	return { settings: carried, dailyGoalMinutes };
}

type Store = Pick<Storage, "getItem" | "setItem">;

/** The saved record under `key`, or an empty one. */
const saved = (storage: Store, key: string): Record<string, unknown> => {
	const value = readJson(storage, key);
	return isRecord(value) ? value : {};
};

/**
 * Put carried settings on this device, under the keys 2.0 reads them from. A setting the
 * reader has already chosen in 2.0 stays as it is, so a later import never overwrites it.
 * True when anything was written.
 */
export function applyCarriedSettings(
	carried: CarriedSettings,
	storage: Store | undefined,
): boolean {
	if (!storage) return false;
	let wrote = false;
	const write = (key: string, value: unknown) => {
		writeJson(storage, key, value);
		wrote = true;
	};

	const reader = saved(storage, READER_PREFS_KEY);
	const newReader = Object.entries(carried.reader).filter(
		([key]) => !(key in reader),
	);
	if (newReader.length > 0) {
		write(READER_PREFS_KEY, { ...reader, ...Object.fromEntries(newReader) });
	}

	const audio = saved(storage, AUDIO_PREFS_KEY);
	const nextAudio: Record<string, unknown> = { ...audio };
	let audioChanged = false;
	for (const key of ["tick", "interfaceSounds", "tickPitch"] as const) {
		const value = carried.audio[key];
		if (value !== undefined && !(key in audio)) {
			nextAudio[key] = value;
			audioChanged = true;
		}
	}
	// A bed chosen in 2.0 may still be saved the older way, one under `ambient`.
	if (carried.audio.beds && !("beds" in audio) && !("ambient" in audio)) {
		nextAudio.beds = carried.audio.beds;
		audioChanged = true;
	}
	if (carried.audio.ambientVolume !== undefined) {
		const volumes = isRecord(audio.volumes) ? audio.volumes : {};
		if (!("ambient" in volumes)) {
			nextAudio.volumes = { ...volumes, ambient: carried.audio.ambientVolume };
			audioChanged = true;
		}
	}
	if (audioChanged) write(AUDIO_PREFS_KEY, nextAudio);

	if (
		carried.focusOnPlay !== undefined &&
		typeof saved(storage, FOCUS_PREFS_KEY).onPlay !== "boolean"
	) {
		write(FOCUS_PREFS_KEY, { onPlay: carried.focusOnPlay });
	}

	if (carried.appearance !== undefined) {
		try {
			if (storage.getItem(APPEARANCE_STORAGE_KEY) === null) {
				storage.setItem(APPEARANCE_STORAGE_KEY, carried.appearance);
				wrote = true;
			}
		} catch {
			// Storage out of reach: the settings simply do not carry.
		}
	}
	if (carried.identity) {
		const profile = saved(storage, PROFILE_PREFS_KEY);
		const next = { ...profile };
		if (carried.identity.name && !nameFrom(profile.name)) {
			next.name = carried.identity.name;
		}
		if (carried.identity.photo && !photoFrom(profile.photo)) {
			next.photo = carried.identity.photo;
		}
		if (next.name !== profile.name || next.photo !== profile.photo) {
			write(PROFILE_PREFS_KEY, next);
		}
	}
	return wrote;
}
