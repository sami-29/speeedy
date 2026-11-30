import { describe, expect, it } from "vitest";
import {
	DEFAULT_TRAINING_SETTINGS,
	loadTrainingSettings,
	saveTrainingSettings,
	TRAINING_PREFS_KEY,
} from "../src/lib/training/drills/settings.ts";

const memory = (initial: Record<string, string> = {}) => {
	const items = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => {
			items.set(key, value);
		},
	};
};

describe("training settings", () => {
	it("defaults to 250 WPM, two words at a time and no ramp", () => {
		expect(DEFAULT_TRAINING_SETTINGS).toEqual({
			wpm: 250,
			chunkWidth: 2,
			ramp: false,
		});
		expect(loadTrainingSettings(memory())).toEqual(DEFAULT_TRAINING_SETTINGS);
		expect(loadTrainingSettings(undefined)).toEqual(DEFAULT_TRAINING_SETTINGS);
	});

	it("remembers the ramp, the speed and the width on this device", () => {
		const storage = memory();
		saveTrainingSettings(storage, { wpm: 420, chunkWidth: 4, ramp: true });
		expect(loadTrainingSettings(storage)).toEqual({
			wpm: 420,
			chunkWidth: 4,
			ramp: true,
		});
	});

	it("holds a stored value to its range and ignores a damaged one", () => {
		const out = memory({
			[TRAINING_PREFS_KEY]: JSON.stringify({
				wpm: 99_999,
				chunkWidth: 1,
				ramp: "yes",
			}),
		});
		expect(loadTrainingSettings(out)).toEqual({
			wpm: 1600,
			chunkWidth: 2,
			ramp: false,
		});
		expect(
			loadTrainingSettings(memory({ [TRAINING_PREFS_KEY]: "{not json" })),
		).toEqual(DEFAULT_TRAINING_SETTINGS);
	});
});
