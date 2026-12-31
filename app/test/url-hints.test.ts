import { describe, expect, it } from "vitest";
import {
	loadReaderMode,
	loadReaderSettings,
	READER_PREFS_KEY,
	saveReaderMode,
	saveReaderSettings,
} from "../src/lib/reader/prefs.ts";
import { DEFAULT_READER_SETTINGS } from "../src/lib/reader/settings.ts";
import {
	applyUrlHints,
	hasUrlHints,
	mergeUrlHints,
	parseUrlHints,
	urlHintKeys,
} from "../src/lib/reader/url-hints.ts";
import {
	beginVisit,
	editVisit,
	resetVisit,
} from "../src/lib/reader/visit-settings.ts";
import { memoryStorage as memory } from "./fake-audio.ts";

describe("URL reader hints", () => {
	it("reads wpm, mode and steady=1 from a query", () => {
		const hints = parseUrlHints("?wpm=220&mode=pacer&steady=1");
		expect(hints).toEqual({
			settings: { wpm: 220, punctuationPauses: false },
			mode: "pacer",
		});
		expect(urlHintKeys(hints)).toEqual(["wpm", "punctuationPauses"]);
		expect(hasUrlHints(hints)).toBe(true);
	});

	it("reads a URLSearchParams too, and ignores unknown params", () => {
		expect(
			parseUrlHints(new URLSearchParams("wpm=300&mode=ticker&other=1")),
		).toEqual({ settings: { wpm: 300 }, mode: "ticker" });
	});

	it("clamps wpm to the reader's bounds and rounds it", () => {
		expect(parseUrlHints("?wpm=50").settings.wpm).toBe(50);
		expect(parseUrlHints("?wpm=49").settings.wpm).toBe(50);
		expect(parseUrlHints("?wpm=9999").settings.wpm).toBe(1600);
		expect(parseUrlHints("?wpm=220.6").settings.wpm).toBe(221);
	});

	it("ignores malformed wpm, unknown modes and other steady values", () => {
		for (const search of [
			"?wpm=fast",
			"?wpm=",
			"?wpm=220x",
			"?mode=scroll",
			"?steady=0",
			"?steady=true",
			"?other=1",
		]) {
			const hints = parseUrlHints(search);
			expect(hints, search).toEqual({ settings: {} });
			expect(hasUrlHints(hints), search).toBe(false);
		}
	});

	it("applies only the keys the hint names", () => {
		const saved = { ...DEFAULT_READER_SETTINGS, wpm: 300, bionic: true };
		const next = applyUrlHints(saved, { settings: { wpm: 220 } });
		expect(next).toEqual({ ...saved, wpm: 220 });
		expect(next.punctuationPauses).toBe(true);
		expect(saved.wpm).toBe(300);
	});

	it("merges query hints with the later set winning", () => {
		expect(
			mergeUrlHints(
				{ settings: { wpm: 220 }, mode: "pacer" },
				{ settings: { punctuationPauses: false }, mode: "ticker" },
			),
		).toEqual({
			settings: { wpm: 220, punctuationPauses: false },
			mode: "ticker",
		});
	});
});

describe("Visit-only (nosave) URL hints", () => {
	const saved = {
		...DEFAULT_READER_SETTINGS,
		wpm: 300,
		punctuationPauses: true,
		bionic: false,
	};

	it("applies hints to the Visit without touching the saved baseline", () => {
		const state = beginVisit(
			saved,
			parseUrlHints("?wpm=220&steady=1&mode=pacer"),
		);
		expect(state.saved).toEqual(saved);
		expect(state.active).toMatchObject({
			wpm: 220,
			punctuationPauses: false,
		});
		expect(state.overridden).toEqual(["wpm", "punctuationPauses"]);
		expect(state.mode).toBe("pacer");
	});

	it("changing an unrelated setting saves only the baseline and that change", () => {
		const storage = memory();
		saveReaderSettings(storage, saved);
		let state = beginVisit(saved, parseUrlHints("?wpm=220&steady=1"));

		state = editVisit(state, { bionic: true });
		expect(state.saved).toEqual({ ...saved, bionic: true });
		expect(state.active).toMatchObject({
			wpm: 220,
			punctuationPauses: false,
			bionic: true,
		});
		expect(state.overridden).toEqual(["wpm", "punctuationPauses"]);

		// What the reader persists is the baseline, never the hinted values.
		saveReaderSettings(storage, state.saved);
		expect(loadReaderSettings(storage)).toEqual({ ...saved, bionic: true });
		expect(storage.getItem(READER_PREFS_KEY)).not.toContain('"wpm":220');
		expect(storage.getItem(READER_PREFS_KEY)).not.toContain(
			'"punctuationPauses":false',
		);
	});

	it("editing an overridden setting promotes that key and clears its hint", () => {
		let state = beginVisit(saved, parseUrlHints("?wpm=220&steady=1"));
		state = editVisit(state, { wpm: 350 });

		// The speed is the text's own (its Text Speed), not the saved Usual Speed.
		expect(state.saved).toEqual(saved);
		expect(state.text).toBe(350);
		expect(state.active).toMatchObject({
			wpm: 350,
			punctuationPauses: false,
		});
		expect(state.overridden).toEqual(["punctuationPauses"]);

		state = editVisit(state, { punctuationPauses: true });
		expect(state.saved).toEqual({ ...saved, punctuationPauses: true });
		expect(state.overridden).toEqual([]);
	});

	it("resetting to yours restores the saved baseline and drops every hint", () => {
		const state = beginVisit(
			saved,
			parseUrlHints("?wpm=220&steady=1&mode=listen"),
		);
		const reset = resetVisit(state);

		expect(reset.restore).toEqual({
			wpm: 300,
			punctuationPauses: true,
		});
		expect(reset.active).toEqual(saved);
		expect(reset.saved).toEqual(saved);
		expect(reset.overridden).toEqual([]);
		expect(reset.mode).toBeUndefined();
	});

	it("reports the Sync patch against the saved baseline when a URL hint was accepted", () => {
		const state = beginVisit(saved, parseUrlHints("?steady=1"));
		const next = editVisit(state, { punctuationPauses: false });
		expect(next.sync).toEqual([["punctuationPauses", false]]);
		expect(next.saved.punctuationPauses).toBe(false);
	});

	it("remembers the last Reading Mode separately from Visit hints", () => {
		const storage = memory();
		expect(loadReaderMode(storage)).toBe("rsvp");
		saveReaderMode(storage, "pacer");
		expect(loadReaderMode(storage)).toBe("pacer");
		storage.setItem("speeedy.reader.mode", JSON.stringify("unknown"));
		expect(loadReaderMode(storage)).toBe("rsvp");
	});
});
