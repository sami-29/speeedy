import type { Frame, Timeline } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import { remaining } from "../src/lib/reader/remaining.ts";

/** A Timeline of Frames with these word counts, each 240ms long. */
function timeline(words: number[]): Timeline {
	const frames = words.map(
		(count, i) =>
			({
				text: "x",
				words: count,
				startMs: i * 240,
				durationMs: 240,
			}) as unknown as Frame,
	);
	return { frames, totalMs: words.length * 240 };
}

describe("remaining", () => {
	it("counts the word on screen as the first of the text, and all of them", () => {
		expect(remaining(timeline([1, 1, 1, 1]), 0, 250, 250)).toEqual({
			word: 1,
			words: 4,
			ms: 960,
		});
	});

	it("counts words, not Frames, when a Frame holds several", () => {
		const place = remaining(timeline([2, 2, 3, 1]), 2, 250, 250);
		expect(place.word).toBe(5);
		expect(place.words).toBe(8);
		expect(place.ms).toBe(480);
	});

	it("gives the time left at the reader's speed, not the speed the Timeline was built at", () => {
		// Built at 250, read at 500: half the time.
		expect(remaining(timeline([1, 1, 1, 1]), 0, 250, 500).ms).toBe(480);
	});

	it("is the start of an empty text", () => {
		expect(remaining({ frames: [], totalMs: 0 }, 0, 250, 250)).toEqual({
			word: 0,
			words: 0,
			ms: 0,
		});
	});

	it("holds a place past the end to the last word", () => {
		expect(remaining(timeline([1, 1]), 9, 250, 250)).toEqual({
			word: 2,
			words: 2,
			ms: 240,
		});
	});
});
