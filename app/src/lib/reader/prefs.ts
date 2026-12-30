import { isRecord, readJson, writeJson } from "../device-storage.ts";
import { displaySettingsFrom } from "./display/settings.ts";
import { DEFAULT_MODE_ID, type ModeId } from "./modes.ts";
import {
	POMODORO_BREAK_RANGE,
	POMODORO_FOCUS_RANGE,
	POMODORO_LONG_BREAK_RANGE,
	POMODORO_ROUNDS_RANGE,
} from "./pomodoro/settings.ts";
import {
	clampRange,
	DEFAULT_READER_SETTINGS,
	MAX_CHUNK_SIZE,
	MIN_CHUNK_SIZE,
	PARAGRAPH_PAUSE_RANGE,
	PAUSE_VIEWS,
	RAMP_LENGTH_RANGE,
	RAMP_TARGET_RANGE,
	REWIND_STEP_RANGE,
	type ReaderSettings,
	SENTENCE_PAUSE_RANGE,
} from "./settings.ts";
import { TINT_INTENSITY_RANGE, TINTS } from "./tint/settings.ts";
import { clampWpm } from "./wpm.ts";

/**
 * The reader settings, remembered on this device. Numbers, switches and ids, never text;
 * not a synced setting, so they never leave the device.
 */
export const READER_PREFS_KEY = "speeedy.reader";

/** The last Reading Mode the reader chose on this device. */
export const READER_MODE_KEY = "speeedy.reader.mode";

const MODE_IDS = ["rsvp", "pacer", "ticker", "listen"] as const;

const SWITCHES = [
	"smartSpeed",
	"punctuationPauses",
	"commaPause",
	"asidePause",
	"speedRamp",
	"countdown",
	"backToSentence",
	"showProgress",
	"showKeytips",
	"removeCitations",
	"pomodoro",
	"pomodoroShowTimer",
] as const;

/** The numbers a reader sets, each held to its range. */
const NUMBERS = [
	["sentencePause", SENTENCE_PAUSE_RANGE],
	["paragraphPause", PARAGRAPH_PAUSE_RANGE],
	["rampTarget", RAMP_TARGET_RANGE],
	["rampLength", RAMP_LENGTH_RANGE],
	["rewindStep", REWIND_STEP_RANGE],
	["tintIntensity", TINT_INTENSITY_RANGE],
	["pomodoroFocusMinutes", POMODORO_FOCUS_RANGE],
	["pomodoroBreakMinutes", POMODORO_BREAK_RANGE],
	["pomodoroLongBreakMinutes", POMODORO_LONG_BREAK_RANGE],
	["pomodoroRounds", POMODORO_ROUNDS_RANGE],
] as const;

/** A full set of settings from anything: what is sound is kept, the rest is the default. */
export function readerSettingsFrom(value: unknown): ReaderSettings {
	if (!isRecord(value)) return { ...DEFAULT_READER_SETTINGS };
	const settings: ReaderSettings = {
		...DEFAULT_READER_SETTINGS,
		...displaySettingsFrom(value),
	};
	if (typeof value.wpm === "number" && Number.isFinite(value.wpm)) {
		settings.wpm = clampWpm(value.wpm);
	}
	if (typeof value.chunkSize === "number" && Number.isFinite(value.chunkSize)) {
		settings.chunkSize = Math.min(
			Math.max(Math.round(value.chunkSize), MIN_CHUNK_SIZE),
			MAX_CHUNK_SIZE,
		);
	}
	for (const key of SWITCHES) {
		if (typeof value[key] === "boolean") settings[key] = value[key];
	}
	for (const [key, range] of NUMBERS) {
		const stored = value[key];
		if (typeof stored === "number" && Number.isFinite(stored)) {
			settings[key] = clampRange(range, stored);
		}
	}
	const view = PAUSE_VIEWS.find((entry) => entry === value.pauseView);
	if (view) settings.pauseView = view;
	const tint = TINTS.find((entry) => entry === value.tint);
	if (tint) settings.tint = tint;
	return settings;
}

/** The saved settings, or the defaults for anything missing, damaged or out of reach. */
export function loadReaderSettings(
	storage: Pick<Storage, "getItem"> | undefined,
): ReaderSettings {
	return readerSettingsFrom(readJson(storage, READER_PREFS_KEY));
}

/** Keep the settings. A blocked or full store is not an error: they last for this visit. */
export function saveReaderSettings(
	storage: Pick<Storage, "setItem"> | undefined,
	settings: ReaderSettings,
): void {
	writeJson(storage, READER_PREFS_KEY, settings);
}

/**
 * Keep only the settings that changed from `before` to `after`, over what is stored now, so
 * another tab's change to any other setting, the Usual Speed among them, stays. Nothing
 * changed: nothing is written.
 */
export function saveChangedReaderSettings(
	storage: Pick<Storage, "getItem" | "setItem"> | undefined,
	before: ReaderSettings,
	after: ReaderSettings,
): void {
	const changed = Object.entries(after).filter(
		([key, value]) =>
			JSON.stringify(value) !==
			JSON.stringify(before[key as keyof ReaderSettings]),
	);
	if (changed.length === 0) return;
	saveReaderSettings(storage, {
		...loadReaderSettings(storage),
		...Object.fromEntries(changed),
	});
}

/** The last Reading Mode chosen here, or RSVP when none is stored or it is damaged. */
export function loadReaderMode(
	storage: Pick<Storage, "getItem"> | undefined,
): ModeId {
	const stored = readJson(storage, READER_MODE_KEY);
	return typeof stored === "string" &&
		(MODE_IDS as readonly string[]).includes(stored)
		? stored
		: DEFAULT_MODE_ID;
}

/** Remember the Reading Mode the reader chose. */
export function saveReaderMode(
	storage: Pick<Storage, "setItem"> | undefined,
	mode: ModeId,
): void {
	writeJson(storage, READER_MODE_KEY, mode);
}
