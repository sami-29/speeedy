import { isRecord, readJson, writeJson } from "../../device-storage.ts";
import {
	clampRange,
	DEFAULT_READER_SETTINGS,
	MAX_CHUNK_SIZE,
	type NumberRange,
} from "../../reader/settings.ts";
import { clampWpm } from "../../reader/wpm.ts";

/** What the reader sets for the drills. */
export type TrainingSettings = {
	/** The speed a drill is paced at, in words per minute. */
	wpm: number;
	/** Words per flash in chunk-width practice. */
	chunkWidth: number;
	/** Start each run slower and build up to the speed. */
	ramp: boolean;
};

/** Remembered on this device, like the reader's settings. */
export const TRAINING_PREFS_KEY = "speeedy.training";

export const DEFAULT_TRAINING_SETTINGS: TrainingSettings = {
	wpm: DEFAULT_READER_SETTINGS.wpm,
	chunkWidth: 2,
	ramp: false,
};

/** One word at a time is plain RSVP, so practice starts at two. */
export const CHUNK_WIDTH_RANGE: NumberRange = {
	min: 2,
	max: MAX_CHUNK_SIZE,
	step: 1,
	decimals: 0,
};

/** The saved settings, or the defaults for anything missing, damaged or out of reach. */
export function loadTrainingSettings(
	storage: Pick<Storage, "getItem"> | undefined,
): TrainingSettings {
	const stored = readJson(storage, TRAINING_PREFS_KEY);
	const settings = { ...DEFAULT_TRAINING_SETTINGS };
	if (!isRecord(stored)) return settings;
	if (typeof stored.wpm === "number") settings.wpm = clampWpm(stored.wpm);
	if (typeof stored.chunkWidth === "number") {
		settings.chunkWidth = clampRange(CHUNK_WIDTH_RANGE, stored.chunkWidth);
	}
	if (typeof stored.ramp === "boolean") settings.ramp = stored.ramp;
	return settings;
}

export function saveTrainingSettings(
	storage: Pick<Storage, "setItem"> | undefined,
	settings: TrainingSettings,
): void {
	writeJson(storage, TRAINING_PREFS_KEY, settings);
}
