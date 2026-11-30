import { buildTimeline, type Frame } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	type FlashParts,
	flashParts,
	flashTint,
	peripheralWords,
	type Segment,
} from "../src/lib/reader/display/word.ts";

const frames = (text: string, chunkSize = 1): Frame[] =>
	buildTimeline(
		{
			version: 1,
			blocks: [{ kind: "paragraph", text, spans: [] }],
		},
		{ chunkSize },
	).frames;

const OFF = {
	bionic: false,
	focusPosition: "balanced" as const,
	hidePunctuation: false,
};

const text = (segments: Segment[]) => segments.map((s) => s.text).join("");
const split = (parts: FlashParts) => [
	text(parts.before),
	text(parts.pivot),
	text(parts.after),
];
const bold = (parts: FlashParts) =>
	[...parts.before, ...parts.pivot, ...parts.after]
		.filter((segment) => segment.strong)
		.map((segment) => segment.text)
		.join("");

const CORPUS =
	'The "extraordinarily" long (very long) day ended. Naïve café — déjà vu! I am 12.5% sure…';

describe("flashParts", () => {
	it("draws the Engine's own split when every aid is off", () => {
		for (const size of [1, 2, 5]) {
			for (const frame of frames(CORPUS, size)) {
				const parts = flashParts(frame, OFF);
				expect(split(parts)).toEqual([
					frame.orp.before,
					frame.orp.pivot,
					frame.orp.after,
				]);
				expect(bold(parts)).toBe("");
			}
		}
	});

	it("moves the pivot letter early or late within the word", () => {
		const frame = { text: "reading" };
		expect(split(flashParts(frame, OFF))).toEqual(["re", "a", "ding"]);
		expect(
			split(flashParts(frame, { ...OFF, focusPosition: "early" })),
		).toEqual(["r", "e", "ading"]);
		expect(split(flashParts(frame, { ...OFF, focusPosition: "late" }))).toEqual(
			["rea", "d", "ing"],
		);
	});

	it("takes the pivot from the first word of a flash of several", () => {
		const parts = flashParts(
			{ text: "reading the page" },
			{ ...OFF, focusPosition: "late" },
		);
		expect(split(parts)).toEqual(["rea", "d", "ing the page"]);
	});

	it("leaves trailing punctuation off every word, as 1.x did", () => {
		const hide = { ...OFF, hidePunctuation: true };
		expect(split(flashParts({ text: '"Stop," she (quietly)!' }, hide))).toEqual(
			['"S', "t", "op she (quietly"],
		);
		// A word that is nothing but punctuation stays: there would be nothing to show.
		expect(split(flashParts({ text: "..." }, hide))).toEqual(["", "...", ""]);
	});

	it("bolds the first four tenths of each word's letters, whatever the split", () => {
		const parts = flashParts(
			{ text: "extraordinarily big (day)" },
			{ ...OFF, bionic: true },
		);
		// 15 letters: 6 bold. 3 letters: 2. A leading bracket goes with the bold start.
		expect(split(parts)).toEqual(["ext", "r", "aordinarily big (day)"]);
		expect(bold(parts)).toBe("extraobi(da");
		expect(parts.after[0]).toEqual({ text: "ao", strong: true });
	});

	it("keeps a combining mark with its letter, and bolds nothing in punctuation", () => {
		// "été" written as letters followed by combining accents.
		const decomposed = "été";
		expect(
			bold(flashParts({ text: decomposed }, { ...OFF, bionic: true })),
		).toBe("ét");
		expect(bold(flashParts({ text: "—" }, { ...OFF, bionic: true }))).toBe("");
	});
});

describe("flashTint", () => {
	const both = { colourQuotes: true, colourAsides: true };
	const tints = (source: string, size = 1, on = both) =>
		frames(source, size).map((frame) => flashTint(frame, on));

	it("colours words inside quotes and inside brackets", () => {
		expect(tints('He said "go now" and (maybe) left [sic] today.')).toEqual([
			null,
			null,
			"quote",
			"quote",
			null,
			"aside",
			null,
			"aside",
			null,
		]);
	});

	it("colours a flash of several words when any of them is quoted or an aside", () => {
		expect(tints('He said "go now" and stayed (all) day.', 2)).toEqual([
			null,
			"quote",
			null,
			"aside",
		]);
	});

	it("gives quotes the say where both apply", () => {
		expect(tints('"(both)"')).toEqual(["quote"]);
	});

	it("colours nothing that is switched off", () => {
		const source = '"quoted" (aside)';
		expect(
			tints(source, 1, { colourQuotes: false, colourAsides: true }),
		).toEqual([null, "aside"]);
		expect(
			tints(source, 1, { colourQuotes: true, colourAsides: false }),
		).toEqual(["quote", null]);
	});
});

describe("peripheralWords", () => {
	const list = frames("one two three, four five six seven.", 2);

	it("gives the words around the flash, nearest last before and first after", () => {
		expect(peripheralWords(list, 1, 1, false)).toEqual({
			before: "two",
			after: "five",
		});
		expect(peripheralWords(list, 1, 3, false)).toEqual({
			before: "one two",
			after: "five six seven.",
		});
	});

	it("has nothing before the first flash or after the last", () => {
		expect(peripheralWords(list, 0, 2, false).before).toBe("");
		expect(peripheralWords(list, list.length - 1, 2, false).after).toBe("");
	});

	it("hides their trailing punctuation too", () => {
		expect(peripheralWords(list, 2, 3, true)).toEqual({
			before: "two three four",
			after: "seven",
		});
	});
});
