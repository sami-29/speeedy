import { describe, expect, it } from "vitest";
import {
	CHECK_PREFS_KEY,
	loadCheckOffered,
	saveCheckOffered,
} from "../src/lib/reader/check-prefs.ts";
import { memoryStorage } from "./fake-audio.ts";

describe("the Check yourself switch on this device", () => {
	it("is on until the reader turns it off", () => {
		expect(loadCheckOffered(memoryStorage())).toBe(true);
		expect(loadCheckOffered(undefined)).toBe(true);
	});

	it("keeps an off, and an on again", () => {
		const storage = memoryStorage();
		saveCheckOffered(storage, false);
		expect(loadCheckOffered(storage)).toBe(false);
		saveCheckOffered(storage, true);
		expect(loadCheckOffered(storage)).toBe(true);
	});

	it("stores one flag and nothing else", () => {
		const storage = memoryStorage();
		saveCheckOffered(storage, false);
		expect([...storage.data.keys()]).toEqual([CHECK_PREFS_KEY]);
		expect(JSON.parse(storage.data.get(CHECK_PREFS_KEY) ?? "")).toEqual({
			offered: false,
		});
	});

	it("reads damaged storage as on", () => {
		for (const bad of ["{", "null", "[]", '{"offered":"no"}']) {
			expect(loadCheckOffered(memoryStorage({ [CHECK_PREFS_KEY]: bad }))).toBe(
				true,
			);
		}
	});
});
