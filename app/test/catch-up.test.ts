import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryAiCache } from "../src/lib/ai/cache.ts";
import {
	awayLongEnough,
	catchUpPassage,
	catchUpPlace,
	savedReminder,
	saveReminder,
} from "../src/lib/ai/catch-up.ts";
import { makeReminder } from "../src/lib/ai/client.ts";

const doc = (...texts: string[]) => ({
	blocks: texts.map((text) => ({
		kind: "paragraph" as const,
		text,
		spans: [],
	})),
});
const at = (block: number, offset = 0) => ({ block, offset });
const words = (n: number) => "word ".repeat(n).trim();
const chapters = [1, 3, 5].map((block) => ({
	title: "Heading",
	position: at(block),
}));

describe("Catch me up", () => {
	it("uses the latest read known on opening, including another device", () => {
		const now = 9 * 86400000;
		const then = now - 48 * 3600000;
		expect(
			awayLongEnough({ lastReadAt: then, positionChangedAt: then }, now),
		).toBe(true);
		expect(
			awayLongEnough({ lastReadAt: then, positionChangedAt: then + 1 }, now),
		).toBe(false);
		expect(
			awayLongEnough({ lastReadAt: then + 1, positionChangedAt: then }, now),
		).toBe(false);
		expect(
			awayLongEnough({ lastReadAt: null, positionChangedAt: 0 }, now),
		).toBe(false);
	});
	it("requires 500 words before the place, including earlier chapters", () => {
		for (const n of [499, 500]) {
			const text = words(n);
			expect(catchUpPassage(doc(text, "more"), [], at(1))).toBe(
				n === 500 ? text : undefined,
			);
		}
		expect(
			catchUpPassage(
				doc(words(499), "one", "two", "three", "four", "five"),
				chapters,
				at(5),
			),
		).toBe("three\n\nfour");
	});
	it("posts only the prefix and language, cutting before markers in this block and the next", async () => {
		const prefix = words(500);
		const passage = catchUpPassage(
			doc(prefix + "!SPOILER", "NEXT"),
			[],
			at(0, prefix.length),
		);
		expect(passage).toBe(prefix);
		const sent: unknown[] = [];
		await makeReminder(
			{ passage: passage ?? "", language: "en" },
			async (path, init) => {
				sent.push([path, JSON.parse(String(init?.body))]);
				return new Response(null, { status: 503 });
			},
		);
		expect(sent).toEqual([
			["/api/ai/reminder", { passage: prefix, language: "en" }],
		]);
		expect(catchUpPassage(doc(prefix, "SPOILER"), [], at(1, 0))).toBe(prefix);
		expect(catchUpPassage(doc(prefix), [], at(0, -1))).toBeUndefined();
	});
	it("starts at the previous chapter, or the document start in the first", () => {
		const front = words(500);
		const book = doc(front, "One", "first", "Two", "second", "Three", "third");
		expect(catchUpPassage(book, chapters, at(2, 3))).toBe(
			front + "\n\nOne\n\nfir",
		);
		expect(catchUpPassage(book, chapters, at(4, 6))).toBe(
			"One\n\nfirst\n\nTwo\n\nsecond",
		);
		expect(catchUpPassage(book, chapters, at(5))).toBe("Two\n\nsecond");
		expect(catchUpPassage(book, chapters, at(6, 5))).toBe(
			"Two\n\nsecond\n\nThree\n\nthird",
		);
	});
	it("keeps at most the nearest 6,000 words without chapters", () => {
		const last = words(6000);
		expect(catchUpPassage(doc(last), [], at(0, last.length))).toBe(last);
		expect(
			catchUpPassage(doc("drop " + last), [], at(0, last.length + 5)),
		).toBe(last);
		expect(catchUpPassage(doc("drop", last), [], at(1, last.length))).toBe(
			last,
		);
	});
	it("keeps the near end of 6,000 long words, cut at a whole word, and never splits a surrogate at either cut", () => {
		const long = "extraordinarily ".repeat(5999) + "near";
		const kept = catchUpPassage(doc(long), [], at(0, long.length)) ?? "";
		expect(kept.length).toBeLessThanOrEqual(50000);
		expect(kept.length).toBeGreaterThan(49000);
		expect(long.endsWith(kept)).toBe(true);
		expect(kept.startsWith("extraordinarily ")).toBe(true);
		// The 50,000-character cut lands inside the emoji: the whole word it is in goes.
		const near = " aaaaaaaaa".repeat(4999);
		const split = `${words(500)} x😀bbbbbbbbb${near}`;
		expect(catchUpPassage(doc(split), [], at(0, split.length))).toBe(
			near.trim(),
		);
		// A place between the emoji's two halves keeps neither half.
		expect(catchUpPassage(doc(split), [], at(0, words(500).length + 3))).toBe(
			`${words(500)} x`,
		);
	});
	it("reminds of the part before the earlier of the present place and the saved one", () => {
		const saved = at(4, 10);
		// Going back, by Sync or by the reader, is followed.
		expect(catchUpPlace(at(2, 0), saved)).toEqual(at(2, 0));
		expect(catchUpPlace(at(4, 3), saved)).toEqual(at(4, 3));
		// Going forward is not: nothing past the saved place is ever sent.
		expect(catchUpPlace(at(9, 0), saved)).toEqual(saved);
		expect(catchUpPlace(at(4, 11), saved)).toEqual(saved);
		expect(catchUpPlace(saved, saved)).toEqual(saved);
		// No place from the engine yet: the saved one.
		expect(catchUpPlace(undefined, saved)).toEqual(saved);
	});
	it("opens only a reminder for this document and place, never a later one", async () => {
		const cache = memoryAiCache();
		await saveReminder(cache, "book", at(2, 4), "A short reminder.");
		expect(await savedReminder(cache, "book", at(2, 4))).toBe(
			"A short reminder.",
		);
		for (const place of [at(1, 50), at(2, 3), at(8)])
			expect(await savedReminder(cache, "book", place)).toBeUndefined();
		expect(await savedReminder(cache, "other", at(2, 4))).toBeUndefined();
		await cache.removeByHash("book");
		expect(await savedReminder(cache, "book", at(2, 4))).toBeUndefined();
	});
});

// Attacks from the adversarial gate on ticket 120: nothing at or after the reader's place, and
// nothing from before the previous chapter, whatever the text, the chapters or the place.
describe("what a reminder is made from, whatever the document", () => {
	const piece = fc.constantFrom(
		"alpha",
		"caf\u00e9",
		"cafe\u0301",
		"\u{1F600}",
		"x\u0301",
		"don\u2019t",
		"\u4e2d\u6587",
		"3.14",
	);
	const paragraph = fc
		.array(piece, { maxLength: 80 })
		.map((parts) => parts.join(" "));

	it("never holds a word at or after the place, nor text before the previous chapter", () => {
		fc.assert(
			fc.property(
				fc.array(paragraph, { minLength: 2, maxLength: 12 }),
				fc.array(fc.nat(11), { maxLength: 4 }),
				fc.nat(),
				fc.nat(),
				(texts, starts, which, where) => {
					const block = which % texts.length;
					const offset = where % ((texts[block] ?? "").length + 1);
					// A long front block, so that 500 words lie before any place.
					const front = "front ".repeat(600).trim();
					const marked = texts.map((text, i) =>
						i === block
							? `${text.slice(0, offset)}ZZAFTERZZ${text.slice(offset)}`
							: text,
					);
					const book = doc(front, ...marked);
					const chapters = [...new Set(starts.map((s) => s % texts.length))]
						.sort((a, b) => a - b)
						.map((b) => ({ title: "Heading", position: at(b + 1) }));
					const place = at(block + 1, offset);
					const passage = catchUpPassage(book, chapters, place);
					if (passage === undefined) return;
					expect(passage).not.toContain("ZZAFTERZZ");
					const current = [...chapters].filter(
						(chapter) => chapter.position.block <= place.block,
					);
					// With a chapter before the reader's own, the front block is out of reach.
					if (current.length >= 2) expect(passage).not.toContain("front");
					expect(passage.length).toBeLessThanOrEqual(50_000);
				},
			),
			{ numRuns: 1000 },
		);
	});
});
