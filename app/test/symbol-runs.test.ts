import { describe, expect, it, vi } from "vitest";
import { symbolRuns } from "../src/lib/reader/display/word.ts";

const runs = (text: string) =>
	symbolRuns(text)
		.map(({ text, symbol }) => (symbol ? `[${text}]` : text))
		.join("");

describe("symbolRuns", () => {
	it("leaves a word of letters as one plain run", () => {
		expect(symbolRuns("reading")).toEqual([{ text: "reading", symbol: false }]);
		expect(runs("café, naïve; 日本語 — «quoted»")).toBe(
			"café, naïve; 日本語 — «quoted»",
		);
	});

	it("marks a run of block characters", () => {
		expect(symbolRuns("W████")).toEqual([
			{ text: "W", symbol: false },
			{ text: "████", symbol: true },
		]);
		expect(runs("a▓▓b░c")).toBe("a[▓▓]b[░]c");
	});

	it("marks solid shapes, and leaves braille cells, which pass at full size", () => {
		expect(runs("x■●◆y")).toBe("x[■●◆]y");
		expect(runs("W⣿⣿")).toBe("W⣿⣿");
	});

	it("marks colour emoji and keeps each one whole", () => {
		expect(runs("W🟥🟥🟥🟥")).toBe("W[🟥🟥🟥🟥]");
		expect(runs("ok👍🏽!")).toBe("ok[👍🏽]!");
		expect(runs("fam👨‍👩‍👧ily")).toBe("fam[👨‍👩‍👧]ily");
		expect(runs("go🇫🇷")).toBe("go[🇫🇷]");
		expect(runs("n1️⃣")).toBe("n[1️⃣]");
		expect(runs("hot☀️day")).toBe("hot[☀️]day");
	});

	it("leaves symbols drawn as text alone", () => {
		expect(runs("Speeedy™ ©2026 ®")).toBe("Speeedy™ ©2026 ®");
		expect(runs("a→b")).toBe("a→b");
	});

	it("gives nothing for an empty text", () => {
		expect(symbolRuns("")).toEqual([]);
	});

	it("loads and still works in a browser without Intl.Segmenter", async () => {
		vi.resetModules();
		vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined });
		try {
			const word = await import("../src/lib/reader/display/word.ts");
			expect(word.symbolRuns("reading")).toEqual([
				{ text: "reading", symbol: false },
			]);
			expect(word.symbolRuns("W██")).toEqual([{ text: "W██", symbol: true }]);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
