import { AI_LANGUAGES, AI_MAX_TEXT_CHARS } from "@speeedy/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	evidencePosition,
	quizLanguage,
	quizPassage,
} from "../src/lib/ai/passage-text.ts";

const block = (text: string, index = 0, offset = 0) => ({
	kind: "paragraph" as const,
	text,
	block: index,
	offset,
});

describe("the language a quiz is asked for", () => {
	it("is the one the Worker accepts, from any English tag", () => {
		for (const tag of ["en", "en-GB", "EN-us", "en_GB", " en "]) {
			expect(quizLanguage(tag), tag).toBe("en");
		}
	});

	it("is nothing for a language the Worker would refuse", () => {
		for (const tag of ["fr", "und", "", "not a tag", "zh-Hans"]) {
			expect(quizLanguage(tag), tag).toBeUndefined();
		}
	});

	it("only ever gives a language in the Worker's list", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 12 }), (tag) => {
				const found = quizLanguage(tag);
				if (found !== undefined) expect(AI_LANGUAGES).toContain(found);
			}),
		);
	});
});

describe("the text a quiz sends", () => {
	it("is the passage's paragraphs, a blank line apart, and nothing else", () => {
		const sent = quizPassage([
			block("One."),
			block("Two.", 1),
			block("Three.", 2),
		]);
		expect(sent?.text).toBe("One.\n\nTwo.\n\nThree.");
		expect(Object.keys(sent ?? {}).sort()).toEqual(["parts", "text"]);
	});

	it("sends nothing for an empty passage", () => {
		expect(quizPassage([])).toBeUndefined();
		expect(quizPassage([block("   ")])).toBeUndefined();
	});

	it("keeps the end of a passage that is too long, dropping whole paragraphs first", () => {
		const blocks = Array.from({ length: 10 }, (_, i) =>
			block(`para${i} ${"word ".repeat(18).trim()}.`, i),
		);
		const sent = quizPassage(blocks, 100);
		expect(sent).toBeDefined();
		expect(sent?.text.length).toBeLessThanOrEqual(100);
		expect(sent?.text.endsWith(blocks[9]?.text ?? "?")).toBe(true);
		expect(sent?.parts.map((part) => part.block)).toEqual(
			sent?.parts.map((_, i) => 9 - ((sent?.parts.length ?? 0) - 1) + i),
		);
	});

	it("cuts one very long paragraph to its last words, never in the middle of a word", () => {
		const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
		const sent = quizPassage([block(long, 4, 7)], 200);
		expect(sent?.text.length).toBeLessThanOrEqual(200);
		expect(long.endsWith(sent?.text ?? "?")).toBe(true);
		expect(sent?.text).toMatch(/^word\d+ /);
		const part = sent?.parts[0];
		// Its place in the document moves along with the cut.
		expect(part?.block).toBe(4);
		expect(part?.offset).toBe(7 + long.length - (sent?.text.length ?? 0));
	});

	it("never splits a character that takes two code units", () => {
		const text = `${"😀".repeat(300)} end`;
		const sent = quizPassage([block(text)], 101);
		expect(sent?.text.length).toBeLessThanOrEqual(101);
		expect(sent?.text).not.toMatch(/[\ud800-\udbff]$/);
		expect(sent?.text).not.toMatch(/^[\udc00-\udfff]/);
	});

	it("never goes over the Worker's limit, whatever the passage", () => {
		fc.assert(
			fc.property(
				fc.array(fc.string({ minLength: 0, maxLength: 400 }), {
					maxLength: 30,
				}),
				fc.integer({ min: 20, max: 600 }),
				(texts, max) => {
					const sent = quizPassage(
						texts.map((text, i) => block(text, i)),
						max,
					);
					if (sent) {
						expect(sent.text.length).toBeLessThanOrEqual(max);
						expect(sent.text.trim()).not.toBe("");
					}
				},
			),
		);
	});

	it("respects the Worker's own limit by default", () => {
		const huge = block("word ".repeat(30_000));
		const sent = quizPassage([huge]);
		expect(sent?.text.length).toBeLessThanOrEqual(AI_MAX_TEXT_CHARS);
		expect(sent?.text.length).toBeGreaterThan(AI_MAX_TEXT_CHARS - 20);
	});

	it("joins paragraphs without going over the limit with the blank lines", () => {
		const blocks = Array.from({ length: 50 }, (_, i) =>
			block("a".repeat(18), i),
		);
		const sent = quizPassage(blocks, 100);
		expect(sent?.text.length).toBeLessThanOrEqual(100);
	});
});

describe("where a proving sentence is in the document", () => {
	const sent = quizPassage([
		block("Intro words here.", 3, 12),
		block("The \u201ccat\u201d   sat on the mat. Then it left.", 5, 0),
		block("The cat sat on the mat. Then it left.", 6, 0),
	]);

	it("is the document place of the sentence, ignoring spacing and quote style", () => {
		expect(evidencePosition(sent, 'The "cat" sat on the mat.')).toEqual({
			block: 5,
			offset: 0,
		});
		expect(evidencePosition(sent, "Then it left.")).toEqual({
			block: 5,
			offset: 28,
		});
	});

	it("counts from where the paragraph's text begins in the document", () => {
		expect(evidencePosition(sent, "words here.")).toEqual({
			block: 3,
			offset: 12 + 6,
		});
	});

	it("takes the first place when a sentence appears twice", () => {
		expect(evidencePosition(sent, "sat on the mat.")?.block).toBe(5);
	});

	it("is nothing when the sentence is not in the passage", () => {
		expect(evidencePosition(sent, "A dog barked loudly.")).toBeUndefined();
		expect(evidencePosition(sent, "")).toBeUndefined();
		expect(evidencePosition(undefined, "Then it left.")).toBeUndefined();
	});

	it("is nothing when the sentence runs across two paragraphs", () => {
		expect(
			evidencePosition(sent, "Intro words here. The cat sat on the mat."),
		).toBeUndefined();
	});

	it("skips a match in the middle of a word", () => {
		const place = quizPassage([block("bathe cat sat. Also, the cat sat.")]);
		expect(evidencePosition(place, "the cat sat")).toEqual({
			block: 0,
			offset: 21,
		});
	});

	it("only searches the text that was sent", () => {
		const cut = quizPassage(
			[block("Dropped sentence one. Kept sentence two is here now.", 0, 0)],
			28,
		);
		expect(cut?.text).toBe("sentence two is here now.");
		expect(evidencePosition(cut, "Dropped sentence one.")).toBeUndefined();
		expect(evidencePosition(cut, "sentence two is here now.")).toEqual({
			block: 0,
			offset: 27,
		});
	});

	it("finds text in another script", () => {
		const arabic = quizPassage([block("مرحبا بالعالم. كيف حالك اليوم؟", 2, 0)]);
		expect(evidencePosition(arabic, "كيف حالك اليوم؟")).toEqual({
			block: 2,
			offset: 15,
		});
	});
});
