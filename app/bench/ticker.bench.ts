import { buildTimeline } from "@speeedy/engine";
import { bench, describe } from "vitest";
import { createTrack, type Run } from "../src/lib/reader/ticker/track.ts";

// The Ticker's own work, without the page. The frame budget on a phone is checked in a
// browser by `e2e/ticker-perf.spec.ts`.

const WORDS = [
	"the",
	"reader",
	"quietly",
	"opened",
	"an",
	"old",
	"book.",
	"Then",
];
const text = (count: number) =>
	Array.from({ length: count }, (_, i) => WORDS[i % WORDS.length]).join(" ");

const framesOf = (blocks: number, words: number) =>
	buildTimeline(
		{
			version: 1,
			blocks: Array.from({ length: blocks }, () => ({
				kind: "paragraph" as const,
				text: text(words),
				spans: [],
			})),
		},
		{ wpm: 300 },
	).frames;

/** Stands in for the page: a word every 100 pixels. */
const measure = ({ start, end }: Run) => ({
	starts: Array.from({ length: end - start }, (_, i) => i * 100),
	width: (end - start) * 100,
});

const track = (frames: ReturnType<typeof framesOf>) =>
	createTrack({ frames, measure, behind: 700, ahead: 1100 });

// 100 000 words each: in short paragraphs, and as one block.
const paragraphs = framesOf(1000, 100);
const oneBlock = framesOf(1, 100_000);

describe("moving along the Ticker's line, 100 000 words", () => {
	for (const [name, frames] of [
		["1000 paragraphs", paragraphs],
		["one block", oneBlock],
	] as const) {
		const line = track(frames);
		let index = 0;
		let tick = 0;
		bench(`${name}: one tick of the Clock`, () => {
			tick += 1;
			if (tick % 12 === 0) index = (index + 1) % frames.length;
			line.place(index, (tick % 12) / 12);
		});

		bench(`${name}: a seek to somewhere new`, () => {
			index = (index + 7919) % frames.length;
			line.place(index, 0);
		});
	}
});
