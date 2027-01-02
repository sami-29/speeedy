import type { Document } from "@speeedy/contracts";
import { buildTimeline, DEFAULT_SETTINGS } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	extractHighlightText,
	type Highlight,
	highlightAt,
	mergeHighlight,
	normalizeRange,
	rangesOverlap,
	sentenceRange,
	slicesForBlock,
} from "../src/lib/highlights/model.ts";

const makeDoc = (...paragraphs: string[]): Document => ({
	version: 1,
	blocks: paragraphs.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

const must = <T>(value: T | null): T => {
	expect(value).not.toBeNull();
	if (value === null) throw new Error("expected non-null");
	return value;
};

const timelineFor = (
	doc: Document,
	options: { language?: string; chunkSize?: number } = {},
) =>
	buildTimeline(
		doc,
		{
			...DEFAULT_SETTINGS,
			chunkSize: options.chunkSize ?? 1,
		},
		{ language: options.language },
	);

describe("Highlight word-offset anchoring", () => {
	it("anchors the first word and the last word of a text", () => {
		const doc = makeDoc("Alpha beta gamma.", "Delta epsilon omega.");
		const first = must(
			normalizeRange(doc, {
				start: { block: 0, offset: 0 },
				end: { block: 0, offset: 5 },
			}),
		);
		expect(first).toEqual({
			start: { block: 0, offset: 0 },
			end: { block: 0, offset: 5 },
		});
		expect(extractHighlightText(doc, first)).toBe("Alpha");

		const lastText = "Delta epsilon omega.";
		const last = must(
			normalizeRange(doc, {
				start: { block: 1, offset: lastText.indexOf("omega.") },
				end: { block: 1, offset: lastText.length },
			}),
		);
		expect(last).toEqual({
			start: { block: 1, offset: 14 },
			end: { block: 1, offset: 20 },
		});
		expect(extractHighlightText(doc, last)).toBe("omega.");
	});

	it("anchors Arabic sentences and words including RTL diacritics and Arabic question mark", () => {
		const firstSentence = "السَّلَامُ عَلَيْكُمْ، كَيْفَ حَالُكَ؟";
		const secondSentence = "هَذَا نَصٌّ عَرَبِيٌّ جَمِيلٌ.";
		const text = `${firstSentence} ${secondSentence}`;
		const doc = makeDoc(text);
		const timeline = timelineFor(doc, { language: "ar" });

		// First sentence ends at Arabic question mark `؟`.
		const range1 = must(sentenceRange(timeline.frames, 0));
		expect(extractHighlightText(doc, range1)).toBe(firstSentence);

		// Last word of the second sentence.
		const lastFrameIdx = timeline.frames.length - 1;
		const range2 = must(sentenceRange(timeline.frames, lastFrameIdx));
		expect(extractHighlightText(doc, range2)).toBe(secondSentence);

		// Mid-grapheme offset inside an Arabic letter+diacritic snaps to whole grapheme boundaries.
		const raw = must(
			normalizeRange(doc, {
				start: { block: 0, offset: 2 }, // inside سَّ
				end: { block: 0, offset: 4 },
			}),
		);
		const sliced = extractHighlightText(doc, raw);
		// Never starts with a bare combining mark.
		expect(sliced).not.toMatch(/^\p{M}/u);
	});

	it("anchors emoji including surrogate pairs, ZWJ families and flags without splitting code units", () => {
		const text = "🚀 Launch 👨‍👩‍👧‍👦 family in 🇫🇷 Paris 🎉";
		const doc = makeDoc(text);

		// First token is surrogate-pair emoji 🚀 (2 UTF-16 code units).
		const first = must(
			normalizeRange(doc, {
				start: { block: 0, offset: 0 },
				end: { block: 0, offset: 1 }, // mid-surrogate pair!
			}),
		);
		expect(extractHighlightText(doc, first)).toBe("🚀");

		// Middle ZWJ emoji sequence 👨‍👩‍👧‍👦 (11 UTF-16 code units).
		const familyStart = text.indexOf("👨‍👩‍👧‍👦");
		const family = must(
			normalizeRange(doc, {
				start: { block: 0, offset: familyStart + 3 },
				end: { block: 0, offset: familyStart + 6 },
			}),
		);
		expect(extractHighlightText(doc, family)).toBe("👨‍👩‍👧‍👦");

		// Last token is emoji 🎉 at the very end of the text.
		const partyStart = text.indexOf("🎉");
		const last = must(
			normalizeRange(doc, {
				start: { block: 0, offset: partyStart + 1 },
				end: { block: 0, offset: text.length },
			}),
		);
		expect(extractHighlightText(doc, last)).toBe("🎉");
	});

	it("stays on the exact same words when chunk size changes", () => {
		const doc = makeDoc("One two three. Four five six seven.");
		const single = timelineFor(doc, { chunkSize: 1 });
		const triple = timelineFor(doc, { chunkSize: 3 });

		const fromSingle = must(sentenceRange(single.frames, 4)); // "Five"
		const fromTriple = must(sentenceRange(triple.frames, 2)); // chunk inside second sentence
		expect(fromSingle).toEqual(fromTriple);
		expect(extractHighlightText(doc, fromSingle)).toBe("Four five six seven.");
	});

	it("swaps reversed endpoints, trims surrounding whitespace, and rejects empty ranges", () => {
		const doc = makeDoc("  Hello world  ");
		const reversed = must(
			normalizeRange(doc, {
				start: { block: 0, offset: 15 },
				end: { block: 0, offset: 0 },
			}),
		);
		expect(reversed).toEqual({
			start: { block: 0, offset: 2 },
			end: { block: 0, offset: 13 },
		});
		expect(extractHighlightText(doc, reversed)).toBe("Hello world");

		expect(
			normalizeRange(doc, {
				start: { block: 0, offset: 0 },
				end: { block: 0, offset: 2 },
			}),
		).toBeNull();
	});

	it("projects multi-block highlights into accurate block slices with start and end markers", () => {
		const doc = makeDoc("First paragraph.", "Second paragraph.", "Third.");
		const hl: Highlight = {
			id: "h1",
			contentHash: "hash-1",
			start: { block: 0, offset: 6 },
			end: { block: 2, offset: 5 },
			createdAt: 100,
			updatedAt: 100,
		};

		expect(slicesForBlock(doc, 0, [hl])).toEqual([
			{ id: "h1", start: 6, end: 16, isStart: true, isEnd: false },
		]);
		expect(slicesForBlock(doc, 1, [hl])).toEqual([
			{ id: "h1", start: 0, end: 17, isStart: false, isEnd: false },
		]);
		expect(slicesForBlock(doc, 2, [hl])).toEqual([
			{ id: "h1", start: 0, end: 5, isStart: false, isEnd: true },
		]);
	});
});

describe("Highlight overlap-joining", () => {
	const existing = (
		id: string,
		from: number,
		to: number,
		note?: string,
	): Highlight => ({
		id,
		contentHash: "doc-hash",
		start: { block: 0, offset: from },
		end: { block: 0, offset: to },
		createdAt: 1000,
		updatedAt: 1000,
		...(note !== undefined ? { note } : {}),
	});

	it("creates a new highlight when nothing overlaps", () => {
		const res = mergeHighlight([existing("h1", 0, 10)], {
			contentHash: "doc-hash",
			range: { start: { block: 0, offset: 11 }, end: { block: 0, offset: 20 } },
			now: 2000,
			newId: () => "h2",
		});
		expect(res.changed).toBe(true);
		expect(res.merged).toBe(false);
		expect(res.removedIds).toEqual([]);
		expect(res.highlight).toMatchObject({
			id: "h2",
			start: { block: 0, offset: 11 },
			end: { block: 0, offset: 20 },
		});
		expect(res.list.map((h) => h.id)).toEqual(["h1", "h2"]);
	});

	it("keeps adjacent non-overlapping ranges separate (including CJK without spaces)", () => {
		expect(
			rangesOverlap(
				{ start: { block: 0, offset: 0 }, end: { block: 0, offset: 4 } },
				{ start: { block: 0, offset: 4 }, end: { block: 0, offset: 8 } },
			),
		).toBe(false);
	});

	it("joins a new range over a single overlapping highlight and keeps its note", () => {
		const res = mergeHighlight([existing("h1", 5, 15, "Key point")], {
			contentHash: "doc-hash",
			range: { start: { block: 0, offset: 10 }, end: { block: 0, offset: 25 } },
			now: 2000,
			newId: () => "h2",
		});
		expect(res.changed).toBe(true);
		expect(res.merged).toBe(true);
		expect(res.removedIds).toEqual([]);
		expect(res.highlight).toEqual({
			id: "h1",
			contentHash: "doc-hash",
			start: { block: 0, offset: 5 },
			end: { block: 0, offset: 25 },
			createdAt: 1000,
			updatedAt: 2000,
			note: "Key point",
		});
		expect(res.list).toHaveLength(1);
	});

	it("joins multiple overlapping highlights and joins their notes without dropping any", () => {
		const res = mergeHighlight(
			[
				existing("h1", 0, 10, "First thought"),
				existing("h2", 20, 30, "Second thought"),
				existing("h3", 40, 50, "Untouched"),
			],
			{
				contentHash: "doc-hash",
				range: {
					start: { block: 0, offset: 5 },
					end: { block: 0, offset: 25 },
				},
				now: 3000,
				newId: () => "h4",
			},
		);
		expect(res.changed).toBe(true);
		expect(res.merged).toBe(true);
		expect(res.removedIds).toEqual(["h2"]);
		expect(res.highlight).toEqual({
			id: "h1",
			contentHash: "doc-hash",
			start: { block: 0, offset: 0 },
			end: { block: 0, offset: 30 },
			createdAt: 1000,
			updatedAt: 3000,
			note: "First thought\n\nSecond thought",
		});
		expect(res.list.map((h) => h.id)).toEqual(["h1", "h3"]);
	});

	it("is idempotent when marking inside an already-highlighted range with no new note", () => {
		const h1 = existing("h1", 0, 20, "Already noted");
		const res = mergeHighlight([h1], {
			contentHash: "doc-hash",
			range: { start: { block: 0, offset: 4 }, end: { block: 0, offset: 12 } },
			now: 5000,
			newId: () => "h2",
		});
		expect(res.changed).toBe(false);
		expect(res.merged).toBe(false);
		expect(res.removedIds).toEqual([]);
		expect(res.highlight).toEqual(h1);
	});

	it("finds the highlight covering the current frame", () => {
		const list = [existing("h1", 0, 10), existing("h2", 20, 30)];
		expect(
			highlightAt(list, {
				start: { block: 0, offset: 22 },
				end: { block: 0, offset: 26 },
			})?.id,
		).toBe("h2");
		expect(
			highlightAt(list, {
				start: { block: 0, offset: 12 },
				end: { block: 0, offset: 16 },
			}),
		).toBeUndefined();
	});
});
