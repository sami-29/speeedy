import { type Frame, resolveSettings, smartSpeedRule } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	FLASH_MAX_FONT_PX,
	fadesIn,
	HOLD_FRAME_MS,
	heldNow,
	SMART_SPEED_FASTEST,
	shortestFrameMs,
	WORD_HOLD_AROUND_PX,
	WORD_HOLD_PX,
	wordHold,
	wordPx,
} from "../src/lib/reader/display/flash.ts";
import { drillEngineSettings } from "../src/lib/training/drills/pacing.ts";
import { DEFAULT_TRAINING_SETTINGS } from "../src/lib/training/drills/settings.ts";

const pace = (patch: Parameters<typeof resolveSettings>[0] = {}) =>
	resolveSettings(patch);

describe("fadesIn", () => {
	it("fades words while the fastest one lasts as long as the fade", () => {
		expect(fadesIn(pace({ wpm: 750 }), true)).toBe(true);
		expect(fadesIn(pace({ wpm: 751 }), true)).toBe(false);
		expect(fadesIn(pace({ wpm: 576, smartSpeed: true }), true)).toBe(true);
		expect(fadesIn(pace({ wpm: 577, smartSpeed: true }), true)).toBe(false);
	});

	it("never fades words when the reader turned it off", () => {
		expect(fadesIn(pace({ wpm: 250 }), false)).toBe(false);
	});
});

describe("shortestFrameMs", () => {
	it("is one word's time at the set speed", () => {
		expect(shortestFrameMs(pace({ wpm: 300 }))).toBeCloseTo(200, 6);
	});

	it("takes Smart Speed's fastest word", () => {
		expect(shortestFrameMs(pace({ wpm: 300, smartSpeed: true }))).toBeCloseTo(
			200 / 1.3,
			6,
		);
	});

	it("matches the Engine's fastest Smart Speed word", () => {
		const settings = pace({ smartSpeed: true });
		const frame = { text: "a", words: 1 } as Frame;
		expect(smartSpeedRule(frame, { settings } as never)).toBeCloseTo(
			1 / SMART_SPEED_FASTEST,
			9,
		);
	});

	it("counts a chunk as one word, as a chunk can end early on one", () => {
		expect(shortestFrameMs(pace({ wpm: 300, chunkSize: 3 }))).toBeCloseTo(
			200,
			6,
		);
	});

	it("takes the fastest point of a ramp, up or down", () => {
		const up = pace({ wpm: 300, rampSpanWords: 60, rampStart: 1, rampEnd: 2 });
		const down = pace({
			wpm: 300,
			rampSpanWords: 60,
			rampStart: 1.5,
			rampEnd: 1,
		});
		expect(shortestFrameMs(up)).toBeCloseTo(100, 6);
		expect(shortestFrameMs(down)).toBeCloseTo(200 / 1.5, 6);
	});

	it("ignores ramp fractions when no ramp is set", () => {
		expect(
			shortestFrameMs(pace({ wpm: 300, rampSpanWords: 0, rampEnd: 4 })),
		).toBeCloseTo(200, 6);
	});

	it("takes a sprint's speed-up only when sprints run", () => {
		const sprint = pace({
			wpm: 300,
			sprintEveryWords: 50,
			sprintWords: 20,
			sprintSpeedup: 1.5,
		});
		expect(shortestFrameMs(sprint)).toBeCloseTo(200 / 1.5, 6);
		expect(
			shortestFrameMs(pace({ wpm: 300, sprintEveryWords: 50, sprintWords: 0 })),
		).toBeCloseTo(200, 6);
	});

	it("never counts a slow-down as a speed-up", () => {
		const slow = pace({
			wpm: 300,
			sprintEveryWords: 50,
			sprintWords: 20,
			sprintSpeedup: 0.5,
			rampSpanWords: 60,
			rampStart: 0.5,
			rampEnd: 0.7,
		});
		expect(shortestFrameMs(slow)).toBeCloseTo(200, 6);
	});

	it("combines every speed-up", () => {
		const all = pace({
			wpm: 200,
			smartSpeed: true,
			rampSpanWords: 60,
			rampStart: 0.7,
			rampEnd: 1,
			sprintEveryWords: 50,
			sprintWords: 20,
			sprintSpeedup: 1.5,
		});
		expect(shortestFrameMs(all)).toBeCloseTo(300 / 1.3 / 1.5, 6);
	});
});

describe("wordHold", () => {
	it("holds nothing at 350 WPM, and from 360", () => {
		expect(wordHold(pace({ wpm: 350 }), false)).toBeNull();
		expect(wordHold(pace({ wpm: 360 }), false)).toBe(WORD_HOLD_PX);
	});

	it("holds nothing at 270 WPM with Smart Speed, and from 280", () => {
		expect(wordHold(pace({ wpm: 270, smartSpeed: true }), false)).toBeNull();
		expect(wordHold(pace({ wpm: 280, smartSpeed: true }), false)).toBe(
			WORD_HOLD_PX,
		);
	});

	it("allows seven word changes in a second only with a refresh to spare", () => {
		// Six frames, one shown a 60 Hz refresh late, must still last a second.
		expect(6 * HOLD_FRAME_MS - 1000 / 60).toBeGreaterThanOrEqual(1000);
		expect(60_000 / 350).toBeGreaterThanOrEqual(HOLD_FRAME_MS);
		expect(60_000 / 360).toBeLessThan(HOLD_FRAME_MS);
	});

	it("holds words smaller with the words around on", () => {
		expect(wordHold(pace({ wpm: 400 }), true)).toBe(WORD_HOLD_AROUND_PX);
		expect(WORD_HOLD_AROUND_PX).toBeLessThan(WORD_HOLD_PX);
	});

	it("never holds a word at the default text size", () => {
		for (const width of [320, 390, 1440, 2560])
			for (const wordScale of [0.86, 1])
				expect(
					wordPx({ rootPx: 16, width, wordScale, textSize: 100 }),
				).toBeLessThanOrEqual(WORD_HOLD_AROUND_PX);
	});

	it("keeps the hold above the fade's cap, so a held word is drawn at once", () => {
		expect(WORD_HOLD_PX).toBeGreaterThan(FLASH_MAX_FONT_PX);
	});

	it("holds a sprint drill read faster than the hold's speed", () => {
		const drill = drillEngineSettings("sprints", {
			...DEFAULT_TRAINING_SETTINGS,
			wpm: 250,
		});
		// 250 a minute, sprints half as fast again: 375.
		expect(wordHold(pace(drill), false)).toBe(WORD_HOLD_PX);
		const slow = drillEngineSettings("sprints", {
			...DEFAULT_TRAINING_SETTINGS,
			wpm: 220,
		});
		expect(wordHold(pace(slow), false)).toBeNull();
	});
});

describe("wordPx", () => {
	it("uses the reader's root font size for rem units", () => {
		expect(
			wordPx({ width: 1440, rootPx: 32, wordScale: 1, textSize: 100 }),
		).toBeCloseTo(111.2);
	});

	it("draws the word as the stage's CSS does", () => {
		expect(
			wordPx({ rootPx: 16, width: 1440, wordScale: 1, textSize: 100 }),
		).toBeCloseTo(88, 6);
		expect(
			wordPx({ rootPx: 16, width: 2560, wordScale: 0.86, textSize: 250 }),
		).toBeCloseTo(189.2, 6);
		expect(
			wordPx({ rootPx: 16, width: 390, wordScale: 1, textSize: 100 }),
		).toBeCloseTo(16 + 0.055 * 390, 6);
		expect(
			wordPx({ rootPx: 16, width: 320, wordScale: 1, textSize: 100 }),
		).toBeCloseTo(36, 6);
	});
});

describe("heldNow", () => {
	const wide = { rootPx: 16, width: 1440, wordScale: 1, peripheral: false };
	const fast = pace({ wpm: 1600 });

	it("is false at the default size, at any speed", () => {
		expect(heldNow(fast, { ...wide, textSize: 100 })).toBe(false);
		expect(heldNow(fast, { ...wide, textSize: 100, peripheral: true })).toBe(
			false,
		);
	});

	it("is true for a large word on a wide screen at speed", () => {
		expect(heldNow(fast, { ...wide, textSize: 250 })).toBe(true);
	});

	it("is false for a large word read slowly", () => {
		expect(heldNow(pace({ wpm: 300 }), { ...wide, textSize: 250 })).toBe(false);
	});

	it("is false on a phone at the largest size, with the words around off", () => {
		const phone = {
			rootPx: 16,
			width: 390,
			wordScale: 1,
			textSize: 250,
			peripheral: false,
		};
		expect(heldNow(fast, phone)).toBe(false);
	});

	it("is true above 100% with the words around on: they are held at that size", () => {
		const phone = {
			rootPx: 16,
			width: 390,
			wordScale: 1,
			textSize: 110,
			peripheral: true,
		};
		expect(heldNow(fast, phone)).toBe(true);
	});
});
