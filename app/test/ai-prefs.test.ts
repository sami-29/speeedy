import { describe, expect, it } from "vitest";
import {
	AI_HIDDEN_KEY,
	AI_WITHDRAW_PENDING_KEY,
	aiPermissionChanged,
	loadAiHidden,
	loadAiWithdrawPending,
	onAiPermissionChange,
	quizOffered,
	saveAiHidden,
	saveAiWithdrawPending,
} from "../src/lib/ai/prefs.ts";
import { memoryStorage } from "./fake-audio.ts";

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

	it("reads damaged storage as shown", () => {
		for (const bad of ["{", "null", '"yes"', "0", "[]"]) {
			expect(loadAiHidden(memoryStorage({ [AI_HIDDEN_KEY]: bad }))).toBe(false);
		}
	});

	it("stores only the hidden flag and never writes the retired device-wide consent key", () => {
		const storage = memoryStorage();
		saveAiHidden(storage, true);
		expect([...storage.data.keys()]).toEqual([AI_HIDDEN_KEY]);
		expect(storage.data.has("speeedy.ai.consent")).toBe(false);
	});

	it("persists a pending withdrawal across reloads until cleared", () => {
		const storage = memoryStorage();
		expect(loadAiWithdrawPending(storage)).toBe(false);
		expect(loadAiWithdrawPending(undefined)).toBe(false);
		saveAiWithdrawPending(storage, true);
		expect(loadAiWithdrawPending(storage)).toBe(true);
		expect(storage.data.get(AI_WITHDRAW_PENDING_KEY)).toBe("true");
		saveAiWithdrawPending(storage, false);
		expect(loadAiWithdrawPending(storage)).toBe(false);
	});
});

describe("cross-tab AI permission notifications (ticket 160)", () => {
	it("notifies listeners when permission changes and stops after unsubscribe", () => {
		let count = 0;
		const stop = onAiPermissionChange(() => {
			count += 1;
		});
		aiPermissionChanged();
		expect(count).toBe(1);
		stop();
		aiPermissionChanged();
		expect(count).toBe(1);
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
