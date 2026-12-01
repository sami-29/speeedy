import { describe, expect, it } from "vitest";
import {
	loadReaderSettings,
	READER_PREFS_KEY,
} from "../src/lib/reader/prefs.ts";
import { memoryStorage as memory } from "./fake-audio.ts";

const stored = (value: unknown) => {
	const storage = memory();
	storage.data.set(READER_PREFS_KEY, JSON.stringify(value));
	return loadReaderSettings(storage);
};

describe("the colour tint on this device", () => {
	it("is off until the reader picks one", () => {
		expect(loadReaderSettings(memory())).toMatchObject({
			tint: "none",
			tintIntensity: 60,
		});
	});

	it("comes back as it was saved", () => {
		for (const tint of ["peach", "mint", "parchment"]) {
			expect(stored({ tint, tintIntensity: 30 })).toMatchObject({
				tint,
				tintIntensity: 30,
			});
		}
	});

	it("is none for a tint it does not know", () => {
		for (const tint of ["blue", 1, null]) {
			expect(stored({ tint })).toMatchObject({ tint: "none" });
		}
	});

	it("holds the intensity between 10% and the theme's full 100%", () => {
		expect(stored({ tintIntensity: 500 }).tintIntensity).toBe(100);
		expect(stored({ tintIntensity: 0 }).tintIntensity).toBe(10);
		expect(stored({ tintIntensity: 44.6 }).tintIntensity).toBe(45);
		expect(stored({ tintIntensity: "strong" }).tintIntensity).toBe(60);
	});
});
