import type { Block, Document } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import {
	extractTarget,
	isRetypePlace,
	placeOf,
	targetFromText,
} from "../src/lib/retype/index.ts";

const paragraph = (text: string): Block => ({
	kind: "paragraph",
	text,
	spans: [],
});

const documentOf = (...blocks: Block[]): Document => ({
	version: 1,
	blocks,
});

describe("retype target extraction", () => {
	it("takes text blocks in order and skips non-text blocks and empty ones", () => {
		const target = extractTarget(
			documentOf(
				{ kind: "heading", level: 1, text: "Title", spans: [] },
				paragraph(""),
				{ kind: "image-placeholder", alt: "A picture" },
				{ kind: "list-item", depth: 0, ordered: false, text: "One", spans: [] },
				paragraph("   \t  "),
				paragraph("😀 🎉"),
				{ kind: "quote", text: "Two", spans: [] },
			),
		);
		expect(target.text).toBe("Title\nOne\nTwo");
		expect(target.blocks).toEqual([
			{ block: 0, start: 0, end: 5 },
			{ block: 3, start: 6, end: 9 },
			{ block: 6, start: 10, end: 13 },
		]);
	});

	it("keeps every common keyboard character, accents and typographic equivalents", () => {
		const text =
			"Café e\u0301 — “quoted” ‘single’ wait… 123 !@#$%^&*()_+-=[]{};:'\",.<>/?\\|`~ Привет Καλημέρα";
		expect(targetFromText(text).text).toBe(text);
	});

	it("skips emoji and symbols no common keyboard can type", () => {
		const target = targetFromText(
			"Hello 😀 world ★ © ™ → ∞ █ ‍\u200b\uFE0F done!",
		);
		expect(target.text).toBe("Hello world done!");
	});

	it("preserves word boundaries around skipped characters", () => {
		expect(targetFromText("Hello👋world").text).toBe("Hello world");
		expect(targetFromText("a😀b").text).toBe("a b");
		expect(targetFromText("Hello👋!").text).toBe("Hello!");
		expect(targetFromText("Hello!👋world").text).toBe("Hello! world");
		expect(targetFromText("Hello 👋 world").text).toBe("Hello world");
		expect(targetFromText("a😀😀😀b").text).toBe("a b");
		expect(targetFromText("😀Hello😀").text).toBe("Hello");
		expect(targetFromText("Hello!👋world").wordCount).toBe(2);
	});

	it("normalises whitespace inside blocks and joins blocks with a line break", () => {
		const target = extractTarget(
			documentOf(
				paragraph("  one\t two \n three  "),
				paragraph("four\u00a0five"),
			),
		);
		expect(target.text).toBe("one two three\nfour five");
	});

	it("records word tokens, skipping punctuation-only tokens", () => {
		const target = targetFromText("Hello, world! — don’t stop…");
		expect(target.words).toEqual([
			{ start: 0, end: 6 },
			{ start: 7, end: 13 },
			{ start: 16, end: 21 },
			{ start: 22, end: 27 },
		]);
		expect(target.wordCount).toBe(4);
		for (const word of target.words)
			expect(target.text.slice(word.start, word.end)).toBeTruthy();
	});

	it("counts words containing letters or numbers across line breaks", () => {
		const target = targetFromText("one\ntwo 42\n—\nthree");
		expect(
			target.words.map((word) => target.text.slice(word.start, word.end)),
		).toEqual(["one", "two", "42", "three"]);
		expect(target.wordCount).toBe(4);
	});
});

describe("the retype place", () => {
	const target = targetFromText("Hello, world! Again");

	it("sits at the start before any word is finished", () => {
		expect(placeOf(target, 0)).toEqual({ offset: 0, finishedWords: 0 });
		expect(placeOf(target, 3)).toEqual({ offset: 0, finishedWords: 0 });
	});

	it("moves to the next word's start when a whole word is finished", () => {
		expect(placeOf(target, 6)).toEqual({ offset: 7, finishedWords: 1 });
		expect(placeOf(target, 10)).toEqual({ offset: 7, finishedWords: 1 });
		expect(placeOf(target, 13)).toEqual({ offset: 14, finishedWords: 2 });
		expect(placeOf(target, 19)).toEqual({ offset: 19, finishedWords: 3 });
	});

	it("never goes past the end of the window it is given", () => {
		expect(placeOf(target, 13, 13)).toEqual({
			offset: 13,
			finishedWords: 2,
		});
		expect(placeOf(target, 100)).toEqual({ offset: 19, finishedWords: 3 });
	});

	it("stays at the start while no word is finished, even after leading punctuation", () => {
		const leading = targetFromText("— Hello world");
		expect(placeOf(leading, 0)).toEqual({ offset: 0, finishedWords: 0 });
		expect(placeOf(leading, 4)).toEqual({ offset: 0, finishedWords: 0 });
		expect(placeOf(leading, 7)).toEqual({ offset: 8, finishedWords: 1 });
		const punctuationOnly = targetFromText("--- ...");
		expect(placeOf(punctuationOnly, 0)).toEqual({
			offset: 0,
			finishedWords: 0,
		});
	});

	it("checks the shape of a stored place", () => {
		expect(isRetypePlace({ offset: 0, finishedWords: 0 })).toBe(true);
		for (const bad of [
			null,
			undefined,
			{ offset: -1, finishedWords: 0 },
			{ offset: 0.5, finishedWords: 0 },
			{ offset: 0, finishedWords: -1 },
			{ offset: Number.NaN, finishedWords: 0 },
			{ offset: 0 },
			{ offset: 0, finishedWords: 0, extra: true },
		])
			expect(isRetypePlace(bad), JSON.stringify(bad)).toBe(false);
	});
});
