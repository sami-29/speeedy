import { describe, expect, it } from "vitest";
import {
	createTypingSession,
	FREE_SAMPLE_WORDS,
	hitFreeSampleLimit,
	isSampleLimited,
	placeAfterRun,
	sampleEnd,
	targetFromText,
	typingWindow,
} from "../src/lib/retype/index.ts";

const wordsTarget = (count: number) =>
	targetFromText(
		Array.from({ length: count }, (_, index) => `word${index + 1}`).join(" "),
	);

describe("the free 1,000-word sample", () => {
	it("does not limit a document of 1,000 words or fewer", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS);
		expect(sampleEnd(target)).toBe(target.text.length);
		expect(isSampleLimited(target)).toBe(false);
		expect(hitFreeSampleLimit(target, target.text.length, false)).toBe(false);
		expect(typingWindow(target, { hasPlus: false })).toEqual({
			start: 0,
			end: target.text.length,
			sampleEnd: target.text.length,
			limited: false,
			sampleWords: FREE_SAMPLE_WORDS,
			placePreserved: false,
		});
	});

	it("ends at the 1,000th word, never in the middle of a word", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS + 2);
		const end = sampleEnd(target);
		expect(end).toBeLessThan(target.text.length);
		expect(target.text.slice(0, end).split(/\s+/)).toHaveLength(
			FREE_SAMPLE_WORDS,
		);
		expect(target.text.slice(0, end)).toMatch(/word1000$/);
		expect(target.text.slice(end)).toBe(" word1001 word1002");
		expect(isSampleLimited(target)).toBe(true);
	});

	it("says when a free reader reaches the sample limit", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS + 1);
		const end = sampleEnd(target);
		expect(hitFreeSampleLimit(target, end - 1, false)).toBe(false);
		expect(hitFreeSampleLimit(target, end, false)).toBe(true);
		expect(hitFreeSampleLimit(target, end + 5, false)).toBe(true);
		expect(hitFreeSampleLimit(target, end, true)).toBe(false);
	});

	it("gives a free reader the whole sample and a Plus reader the whole document", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS + 5);
		const end = sampleEnd(target);
		const free = typingWindow(target, { hasPlus: false });
		expect(free).toMatchObject({
			start: 0,
			end,
			limited: true,
			placePreserved: false,
		});
		const plus = typingWindow(target, { hasPlus: true });
		expect(plus).toMatchObject({
			start: 0,
			end: target.text.length,
			limited: false,
			placePreserved: false,
		});
		expect(plus.sampleEnd).toBe(end);
	});

	it("resumes inside the sample for a free reader, and at the place for Plus", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS + 5);
		const end = sampleEnd(target);
		const place = { offset: 100, finishedWords: 10 };
		expect(typingWindow(target, { hasPlus: false, place })).toMatchObject({
			start: 100,
			end,
			placePreserved: false,
		});
		expect(typingWindow(target, { hasPlus: true, place })).toMatchObject({
			start: 100,
			end: target.text.length,
			placePreserved: false,
		});
	});

	it("starts a reader whose Plus ended at the sample again, keeping a place past it", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS + 5);
		const end = sampleEnd(target);
		const beyond = { offset: target.text.length, finishedWords: 1005 };
		const window = typingWindow(target, { hasPlus: false, place: beyond });
		expect(window).toMatchObject({
			start: 0,
			end,
			limited: true,
			placePreserved: true,
		});
		expect(beyond).toEqual({
			offset: target.text.length,
			finishedWords: 1005,
		});
	});

	it("resumes at the sample end when the place is there, showing the limit", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS + 5);
		const end = sampleEnd(target);
		const atEnd = { offset: end, finishedWords: FREE_SAMPLE_WORDS };
		expect(
			typingWindow(target, { hasPlus: false, place: atEnd }),
		).toMatchObject({
			start: end,
			end,
			limited: true,
			placePreserved: false,
		});
	});

	it("clamps an out-of-range Plus place to the document", () => {
		const target = wordsTarget(5);
		const window = typingWindow(target, {
			hasPlus: true,
			place: { offset: target.text.length + 50, finishedWords: 5 },
		});
		expect(window.start).toBe(target.text.length);
		expect(window.end).toBe(target.text.length);
	});

	it("keeps a Plus place beyond the sample when Plus has ended", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS + 5);
		const saved = { offset: target.text.length, finishedWords: 1005 };
		const typed = { offset: 60, finishedWords: 6 };
		expect(placeAfterRun(target, saved, typed, false)).toBe(saved);
		expect(placeAfterRun(target, saved, typed, true)).toBe(typed);
		expect(placeAfterRun(target, null, typed, false)).toBe(typed);
		const inside = { offset: 40, finishedWords: 4 };
		expect(placeAfterRun(target, inside, typed, false)).toBe(typed);
	});

	it("keeps a free reader's place at the sample end when they finish it", () => {
		const target = wordsTarget(FREE_SAMPLE_WORDS + 2);
		const window = typingWindow(target, { hasPlus: false });
		const session = createTypingSession({
			target,
			startOffset: window.start,
			endOffset: window.end,
			now: () => 0,
		});
		session.setInput(target.text.slice(window.start, window.end));
		const snapshot = session.snapshot();
		expect(snapshot.atEnd).toBe(true);
		expect(snapshot.place).toEqual({
			offset: window.end,
			finishedWords: FREE_SAMPLE_WORDS,
		});
		expect(hitFreeSampleLimit(target, snapshot.cursor, false)).toBe(true);
		const saved = { offset: target.text.length, finishedWords: 1002 };
		expect(placeAfterRun(target, saved, snapshot.place, false)).toBe(saved);
	});
});
