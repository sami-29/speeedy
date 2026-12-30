import { describe, expect, it } from "vitest";
import { memoryAiCache } from "../src/lib/ai/cache.ts";
import {
	awayLongEnough,
	catchUpPassage,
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
	it("keeps the near end of 6,000 long words and never splits a surrogate at either cut", () => {
		const long = "extraordinarily ".repeat(5999) + "near";
		const kept = catchUpPassage(doc(long), [], at(0, long.length)) ?? "";
		expect(kept.length).toBeLessThanOrEqual(50000);
		expect(kept.length).toBeGreaterThan(49000);
		expect(long.endsWith(kept)).toBe(true);
		const split = words(500) + "😀" + "a".repeat(49999);
		expect(catchUpPassage(doc(split), [], at(0, split.length))).toBe(
			"a".repeat(49999),
		);
		expect(catchUpPassage(doc(split), [], at(0, words(500).length + 1))).toBe(
			words(500),
		);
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
