import { describe, expect, it } from "vitest";
import { DEFAULT_READER_SETTINGS } from "../src/lib/reader/settings.ts";
import { speedInUse } from "../src/lib/reader/text-speed.ts";
import { parseUrlHints } from "../src/lib/reader/url-hints.ts";
import {
	beginVisit,
	editVisit,
	offersUsualSpeed,
	resetSettings,
	resetVisit,
	useForNewTexts,
} from "../src/lib/reader/visit-settings.ts";

const usual = { ...DEFAULT_READER_SETTINGS, wpm: 300 };

describe("the speed in use", () => {
	it("is the Usual Speed for a text with no speed of its own", () => {
		expect(speedInUse({ text: null, usual: 300 })).toBe(300);
	});

	it("is the Text Speed once the text has one", () => {
		expect(speedInUse({ text: 450, usual: 300 })).toBe(450);
	});

	it("is this visit's speed over both", () => {
		expect(speedInUse({ visit: 220, text: 450, usual: 300 })).toBe(220);
		expect(speedInUse({ visit: 220, text: null, usual: 300 })).toBe(220);
	});
});

describe("a visit to one text", () => {
	it("opens at the text's own speed", () => {
		const visit = beginVisit(usual, undefined, 450);
		expect(visit.active.wpm).toBe(450);
		expect(visit.saved.wpm).toBe(300);
		expect(visit.text).toBe(450);
	});

	it("opens a new text at the Usual Speed", () => {
		const visit = beginVisit(usual);
		expect(visit.active.wpm).toBe(300);
		expect(visit.text).toBeNull();
	});

	it("opens a Share Link at the link's speed for this visit only", () => {
		const visit = beginVisit(usual, parseUrlHints("?wpm=220"), 450);
		expect(visit.active.wpm).toBe(220);
		expect(visit.text).toBe(450);
		expect(visit.saved.wpm).toBe(300);
	});

	it("keeps a speed change for the text, not as the Usual Speed", () => {
		const edit = editVisit(beginVisit(usual), { wpm: 450 });
		expect(edit.active.wpm).toBe(450);
		expect(edit.text).toBe(450);
		expect(edit.saved.wpm).toBe(300);
		// The Usual Speed did not move, so Sync has nothing to send.
		expect(edit.sync).toEqual([]);
	});

	it("keeps the speed change after a Share Link for the text", () => {
		const edit = editVisit(beginVisit(usual, parseUrlHints("?wpm=220")), {
			wpm: 260,
		});
		expect(edit.active.wpm).toBe(260);
		expect(edit.text).toBe(260);
		expect(edit.saved.wpm).toBe(300);
		expect(edit.overridden).toEqual([]);
	});

	it("still saves every other setting as the reader's own", () => {
		const edit = editVisit(beginVisit(usual, undefined, 450), {
			wpm: 500,
			chunkSize: 2,
		});
		expect(edit.saved).toEqual({ ...usual, chunkSize: 2 });
		expect(edit.text).toBe(500);
		expect(edit.sync).toEqual([["chunkSize", 2]]);
	});

	it("keeps a Lesson's speed for the visit alone", () => {
		const edit = editVisit(beginVisit(usual, undefined, 450), { wpm: 600 }, [
			"wpm",
		]);
		expect(edit.active.wpm).toBe(600);
		expect(edit.text).toBe(450);
		expect(edit.saved.wpm).toBe(300);
		expect(edit.sync).toEqual([]);
	});

	it("resets a Share Link's speed to the Text Speed", () => {
		const reset = resetVisit(beginVisit(usual, parseUrlHints("?wpm=220"), 450));
		expect(reset.restore).toEqual({ wpm: 450 });
		expect(reset.active.wpm).toBe(450);
	});

	it("resets a Share Link's speed to the Usual Speed when the text has none", () => {
		const reset = resetVisit(beginVisit(usual, parseUrlHints("?wpm=220")));
		expect(reset.restore).toEqual({ wpm: 300 });
	});
});

describe("Use for new texts too", () => {
	it("is offered only when the text's speed differs from the Usual Speed", () => {
		expect(offersUsualSpeed(beginVisit(usual))).toBe(false);
		expect(offersUsualSpeed(beginVisit(usual, undefined, 300))).toBe(false);
		expect(offersUsualSpeed(beginVisit(usual, undefined, 450))).toBe(true);
		expect(offersUsualSpeed(editVisit(beginVisit(usual), { wpm: 450 }))).toBe(
			true,
		);
	});

	it("is not offered while a Share Link's speed is on", () => {
		expect(
			offersUsualSpeed(beginVisit(usual, parseUrlHints("?wpm=220"), 450)),
		).toBe(false);
	});

	it("is not offered for a page Preset's speed, which is not the text's own", () => {
		const visit = beginVisit(usual, undefined, 450);
		expect(
			offersUsualSpeed({ ...visit, active: { ...visit.active, wpm: 600 } }),
		).toBe(false);
		// Once the reader changes the speed, it is the text's own again.
		const edited = editVisit(
			{ ...visit, active: { ...visit.active, wpm: 600 } },
			{ wpm: 610 },
		);
		expect(offersUsualSpeed(edited)).toBe(true);
	});

	it("makes the text's speed the Usual Speed and keeps the Text Speed", () => {
		const used = useForNewTexts(beginVisit(usual, undefined, 450));
		expect(used.saved.wpm).toBe(450);
		expect(used.text).toBe(450);
		expect(used.active.wpm).toBe(450);
		expect(used.sync).toEqual([["wpm", 450]]);
		expect(offersUsualSpeed(used)).toBe(false);
	});
});

describe("Reset all settings", () => {
	it("puts the Usual Speed back and lets the open text follow it", () => {
		const reset = resetSettings(
			beginVisit(usual, undefined, 450),
			DEFAULT_READER_SETTINGS,
		);
		expect(reset.saved).toEqual(DEFAULT_READER_SETTINGS);
		expect(reset.active).toEqual(DEFAULT_READER_SETTINGS);
		expect(reset.text).toBeNull();
		expect(reset.sync).toContainEqual(["wpm", DEFAULT_READER_SETTINGS.wpm]);
	});

	it("in a Lesson leaves both speeds alone", () => {
		const reset = resetSettings(
			beginVisit(usual, undefined, 450),
			DEFAULT_READER_SETTINGS,
			["wpm"],
		);
		expect(reset.saved.wpm).toBe(300);
		expect(reset.text).toBe(450);
		expect(reset.active.wpm).toBe(DEFAULT_READER_SETTINGS.wpm);
		expect(reset.sync.map(([key]) => key)).not.toContain("wpm");
	});
});
