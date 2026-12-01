import type { Document } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { convertPosition } from "../src/lib/legacy-import/position.ts";

// Fifty sentences of ten words each, ten to a paragraph: 500 words, so one point is five
// words and the five-point limit is 25 words.
const sentence = (k: number) =>
	`Sentence number ${k} has exactly ten plain words in it.`;
const paragraph = (index: number) =>
	Array.from({ length: 10 }, (_, i) => sentence(index * 10 + i + 1)).join(" ");
const book: Document = {
	version: 1,
	blocks: Array.from({ length: 5 }, (_, p) => ({
		kind: "paragraph" as const,
		text: paragraph(p),
		spans: [],
	})),
};
const textOf = (block: number) => {
	const found = book.blocks[block];
	return found && "text" in found ? found.text : "";
};
const startOf = (block: number, k: number) => ({
	block,
	offset: textOf(block).indexOf(`Sentence number ${k} `),
});

describe("1.x position conversion", () => {
	it("skips the words and snaps back to the start of that sentence", () => {
		// Word 237 is the eighth word of sentence 24, in the third paragraph.
		const result = convertPosition(book, "en", 237, 47);
		expect(result.basis).toBe("words");
		expect(result.position).toEqual(startOf(2, 24));
		expect(result.progress).toBeCloseTo(0.46, 1);
	});

	it("keeps the Position when it is exactly five points from the stored percent", () => {
		// The landing is at word 230, 46 percent in. 51 is five points away.
		const result = convertPosition(book, "en", 237, 51);
		expect(result.basis).toBe("words");
		expect(result.position).toEqual(startOf(2, 24));
	});

	it("falls back to the percent when the landing is more than five points off", () => {
		// 52 is six points from 46: the percent wins, at word 260, the start of sentence 27.
		const result = convertPosition(book, "en", 237, 52);
		expect(result.basis).toBe("percent");
		expect(result.position).toEqual(startOf(2, 27));
	});

	it("falls back to the percent when the stored percent is far below the landing", () => {
		const result = convertPosition(book, "en", 237, 10);
		expect(result.basis).toBe("percent");
		// 10 percent of 500 words is word 50, the first word of sentence 6.
		expect(result.position).toEqual(startOf(0, 6));
	});

	it("uses the percent alone when no word index was kept", () => {
		const result = convertPosition(book, "en", undefined, 40);
		expect(result.basis).toBe("percent");
		// Word 200 opens the third paragraph.
		expect(result.position).toEqual({ block: 2, offset: 0 });
	});

	it("trusts the percent over a word index of 0", () => {
		const result = convertPosition(book, "en", 0, 40);
		expect(result.basis).toBe("percent");
		expect(result.position).toEqual({ block: 2, offset: 0 });
	});

	it("starts at the beginning when nothing was read", () => {
		const result = convertPosition(book, "en", 0, 0);
		expect(result).toEqual({
			position: { block: 0, offset: 0 },
			progress: 0,
			basis: "start",
		});
	});

	it("lands on the paragraph start when the word opens a paragraph", () => {
		const result = convertPosition(book, "en", 300, 60);
		expect(result.position).toEqual({ block: 3, offset: 0 });
	});

	it("clamps a word index past the end to the last sentence", () => {
		const result = convertPosition(book, "en", 9999, 100);
		expect(result.basis).toBe("words");
		expect(result.position).toEqual(startOf(4, 50));
	});

	it("ignores values that are not numbers and clamps a percent past 100", () => {
		expect(convertPosition(book, "en", "12", Number.NaN).basis).toBe("start");
		expect(convertPosition(book, "en", -4, -20).basis).toBe("start");
		const high = convertPosition(book, "en", undefined, 150);
		expect(high.basis).toBe("percent");
		expect(high.position).toEqual(startOf(4, 50));
	});

	it("gives the start for a document with no text", () => {
		const empty: Document = { version: 1, blocks: [] };
		expect(convertPosition(empty, "en", 12, 30)).toEqual({
			position: { block: 0, offset: 0 },
			progress: 0,
			basis: "start",
		});
	});

	it("reads sentences in the document's language, and in English when it is unknown", () => {
		const viaUnknown = convertPosition(book, "und", 237, 47);
		expect(viaUnknown.position).toEqual(startOf(2, 24));
		const viaBadTag = convertPosition(book, "not a tag", 237, 47);
		expect(viaBadTag.position).toEqual(startOf(2, 24));
	});

	it("ends a sentence only inside its own paragraph", () => {
		const loose: Document = {
			version: 1,
			blocks: [
				{ kind: "paragraph", text: "One two three four five", spans: [] },
				{ kind: "paragraph", text: "six seven eight nine ten", spans: [] },
			],
		};
		// Word 7 is "eight", and no full stop ends the first paragraph: it stays in the second.
		const result = convertPosition(loose, "en", 7, 50);
		expect(result.position).toEqual({ block: 1, offset: 0 });
	});
});
