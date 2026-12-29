import { describe, expect, it } from "vitest";
import {
	AI_CONSENT_KEY,
	AI_HIDDEN_KEY,
	loadAiConsent,
	loadAiHidden,
	quizOffered,
	saveAiConsent,
	saveAiHidden,
} from "../src/lib/ai/prefs.ts";
import { memoryStorage } from "./fake-audio.ts";

describe("permission to send text to the AI service", () => {
	it("is not given until the reader says yes", () => {
		expect(loadAiConsent(memoryStorage())).toBe(false);
		expect(loadAiConsent(undefined)).toBe(false);
	});

	it("keeps a yes on this device, and a withdrawal", () => {
		const storage = memoryStorage();
		saveAiConsent(storage, true);
		expect(loadAiConsent(storage)).toBe(true);
		saveAiConsent(storage, false);
		expect(loadAiConsent(storage)).toBe(false);
	});

	it("reads anything but a plain yes as no", () => {
		for (const bad of ["{", "null", "[]", '"yes"', "1", '{"allowed":true}']) {
			expect(loadAiConsent(memoryStorage({ [AI_CONSENT_KEY]: bad }))).toBe(
				false,
			);
		}
	});

	it("stores one flag and nothing else", () => {
		const storage = memoryStorage();
		saveAiConsent(storage, true);
		expect([...storage.data.keys()]).toEqual([AI_CONSENT_KEY]);
	});
});

describe("Hide AI features", () => {
	it("is off until the reader turns it on", () => {
		expect(loadAiHidden(memoryStorage())).toBe(false);
		expect(loadAiHidden(undefined)).toBe(false);
	});

	it("keeps the choice", () => {
		const storage = memoryStorage();
		saveAiHidden(storage, true);
		expect(loadAiHidden(storage)).toBe(true);
		saveAiHidden(storage, false);
		expect(loadAiHidden(storage)).toBe(false);
	});

	it("withdraws the permission when it is turned on", () => {
		const storage = memoryStorage();
		saveAiConsent(storage, true);
		saveAiHidden(storage, true);
		expect(loadAiConsent(storage)).toBe(false);
		// Showing AI again does not bring the permission back: the notice asks again.
		saveAiHidden(storage, false);
		expect(loadAiConsent(storage)).toBe(false);
	});

	it("leaves the permission alone when it is turned off", () => {
		const storage = memoryStorage();
		saveAiConsent(storage, true);
		saveAiHidden(storage, false);
		expect(loadAiConsent(storage)).toBe(true);
	});

	it("reads damaged storage as shown", () => {
		for (const bad of ["{", "null", '"yes"', "0", "[]"]) {
			expect(loadAiHidden(memoryStorage({ [AI_HIDDEN_KEY]: bad }))).toBe(false);
		}
	});

	it("is never sent anywhere: two device flags and no text", () => {
		const storage = memoryStorage();
		saveAiConsent(storage, true);
		saveAiHidden(storage, true);
		expect([...storage.data.keys()].sort()).toEqual([
			AI_CONSENT_KEY,
			AI_HIDDEN_KEY,
		]);
	});
});

describe("when Quiz me is offered", () => {
	it("is offered for English, whatever the region or case", () => {
		for (const language of ["en", "en-GB", "en-us", "EN", "en_GB"]) {
			expect(quizOffered(language, false), language).toBe(true);
		}
	});

	it("is left out for every other language, and for an unknown one", () => {
		for (const language of [
			"fr",
			"de",
			"ar",
			"he",
			"ja",
			"zh-Hans",
			"und",
			"",
		]) {
			expect(quizOffered(language, false), language).toBe(false);
		}
	});

	it("is left out once the reader hides AI features", () => {
		expect(quizOffered("en", true)).toBe(false);
	});
});
