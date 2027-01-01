import type { Document } from "@speeedy/contracts";
import { buildTimeline, type Frame, sentenceBounds } from "@speeedy/engine";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	RESUME_AFTER_MS,
	RESUME_MAX_WORDS,
	type ResumeInput,
	resumeIndex,
} from "../src/lib/reader/resume.ts";

function framesOf(texts: string[], chunkSize = 1, language = "en"): Frame[] {
	const document: Document = {
		version: 1,
		blocks: texts.map((text) => ({ kind: "paragraph", text, spans: [] })),
	};
	return buildTimeline(document, { wpm: 300, chunkSize }, { language }).frames;
}

/** `count` numbered words: `w1 w2 … wN`, the last one ending `end`. */
function words(count: number, end = "."): string {
	return Array.from({ length: count }, (_, i) =>
		i === count - 1 ? `w${i + 1}${end}` : `w${i + 1}`,
	).join(" ");
}

const at = (frames: Frame[], text: string): number => {
	const index = frames.findIndex((frame) => frame.text === text);
	if (index < 0) throw new Error(`no Frame "${text}"`);
	return index;
};

const NOW = 1_800_000_000_000;

/** A paused reader who stopped long enough, did not move and is not in Training. */
function input(
	frames: Frame[],
	index: number,
	change: Partial<ResumeInput> = {},
): ResumeInput {
	return {
		frames,
		index,
		stoppedAt: NOW - RESUME_AFTER_MS,
		now: NOW,
		moved: false,
		training: false,
		enabled: true,
		...change,
	};
}

/** Words from Frame `from` up to (not including) Frame `to`. */
const wordsBetween = (frames: Frame[], from: number, to: number) =>
	frames.slice(from, to).reduce((sum, frame) => sum + frame.words, 0);

describe("where reading starts again after a pause", () => {
	const frames = framesOf(["One two three. Four five six seven. Eight nine."]);

	it("goes back to the start of the sentence after 30 seconds", () => {
		expect(RESUME_AFTER_MS).toBe(30_000);
		expect(resumeIndex(input(frames, at(frames, "six")))).toBe(
			at(frames, "Four"),
		);
	});

	it("stays on the same word after 29.999 seconds", () => {
		expect(
			resumeIndex(
				input(frames, at(frames, "six"), { stoppedAt: NOW - 29_999 }),
			),
		).toBeNull();
		expect(
			resumeIndex(
				input(frames, at(frames, "six"), { stoppedAt: NOW - 29_000 }),
			),
		).toBeNull();
	});

	it("goes back after a long time too", () => {
		expect(
			resumeIndex(
				input(frames, at(frames, "seven."), {
					stoppedAt: NOW - 5 * 24 * 3_600_000,
				}),
			),
		).toBe(at(frames, "Four"));
	});

	it("does nothing on a sentence start", () => {
		expect(resumeIndex(input(frames, at(frames, "Four")))).toBeNull();
		expect(resumeIndex(input(frames, at(frames, "Eight")))).toBeNull();
		expect(resumeIndex(input(frames, 0))).toBeNull();
	});

	it("does nothing after the reader moved during the pause", () => {
		expect(
			resumeIndex(input(frames, at(frames, "six"), { moved: true })),
		).toBeNull();
	});

	it("does nothing with no saved time", () => {
		expect(
			resumeIndex(input(frames, at(frames, "six"), { stoppedAt: null })),
		).toBeNull();
		// A text never read here has a Position time of 0.
		expect(
			resumeIndex(input(frames, at(frames, "six"), { stoppedAt: 0 })),
		).toBeNull();
		expect(
			resumeIndex(input(frames, at(frames, "six"), { stoppedAt: Number.NaN })),
		).toBeNull();
	});

	it("does nothing in Training", () => {
		expect(
			resumeIndex(input(frames, at(frames, "six"), { training: true })),
		).toBeNull();
	});

	it("does nothing with the switch off", () => {
		expect(
			resumeIndex(input(frames, at(frames, "six"), { enabled: false })),
		).toBeNull();
	});

	it("does nothing when the clock went backwards during the pause", () => {
		expect(
			resumeIndex(
				input(frames, at(frames, "six"), { stoppedAt: NOW + 60_000 }),
			),
		).toBeNull();
		expect(
			resumeIndex(input(frames, at(frames, "six"), { now: Number.NaN })),
		).toBeNull();
	});

	it("works in the first and the last sentence", () => {
		expect(resumeIndex(input(frames, at(frames, "three.")))).toBe(0);
		expect(resumeIndex(input(frames, at(frames, "nine.")))).toBe(
			at(frames, "Eight"),
		);
	});

	it("does nothing with no Frames or a Cursor off the Timeline", () => {
		expect(resumeIndex(input([], 0))).toBeNull();
		expect(resumeIndex(input(frames, frames.length))).toBeNull();
		expect(resumeIndex(input(frames, -1))).toBeNull();
		expect(resumeIndex(input(frames, 1.5))).toBeNull();
	});

	it("takes a paragraph start as a sentence start", () => {
		const two = framesOf(["No end here", "Next paragraph goes on"]);
		expect(resumeIndex(input(two, at(two, "goes")))).toBe(at(two, "Next"));
	});
});

describe("a long sentence", () => {
	it("goes back 40 words when more than 40 come before the Cursor", () => {
		expect(RESUME_MAX_WORDS).toBe(40);
		const frames = framesOf([words(60)]);
		expect(resumeIndex(input(frames, at(frames, "w51")))).toBe(
			at(frames, "w11"),
		);
	});

	it("goes to the sentence start when exactly 40 words come before the Cursor", () => {
		const frames = framesOf([`Before. ${words(60)}`]);
		expect(resumeIndex(input(frames, at(frames, "w41")))).toBe(
			at(frames, "w1"),
		);
	});

	it("never goes past the start of the sentence", () => {
		const frames = framesOf([`Short one here. ${words(30)}`]);
		expect(resumeIndex(input(frames, at(frames, "w25")))).toBe(
			at(frames, "w1"),
		);
	});

	it("counts words, not flashes, with several words per flash", () => {
		const frames = framesOf([words(90)], 3);
		const cursor = frames.findIndex((frame) => frame.text.startsWith("w61 "));
		const target = resumeIndex(input(frames, cursor));
		expect(target).not.toBeNull();
		// 13 flashes of 3 words: 39 words, as near 40 as whole flashes allow.
		expect(wordsBetween(frames, target as number, cursor)).toBe(39);
		expect(frames[target as number]?.text.startsWith("w22 ")).toBe(true);
	});

	it("goes to the sentence start with several words per flash", () => {
		const frames = framesOf([`Before it. ${words(20)}`], 3);
		const cursor = frames.findIndex((frame) => frame.text.startsWith("w16 "));
		const target = resumeIndex(input(frames, cursor));
		expect(frames[target as number]?.text.startsWith("w1 ")).toBe(true);
	});
});

describe("right-to-left texts", () => {
	it("finds an Arabic sentence start after a question mark", () => {
		const frames = framesOf(["هل أنت هنا؟ نعم أنا هنا الآن."], 1, "ar");
		expect(resumeIndex(input(frames, at(frames, "هنا")))).toBe(
			at(frames, "نعم"),
		);
	});

	it("finds a Hebrew sentence start after a full stop", () => {
		const frames = framesOf(["שלום לכולם. זה משפט שני כאן."], 1, "he");
		expect(resumeIndex(input(frames, at(frames, "שני")))).toBe(
			at(frames, "זה"),
		);
	});
});

describe("for any Timeline and Cursor", () => {
	const sentence = fc
		.tuple(fc.integer({ min: 1, max: 70 }), fc.constantFrom(".", "?", "!", ""))
		.map(([count, end]) => words(count, end));
	const timeline = fc.record({
		paragraphs: fc.array(fc.array(sentence, { minLength: 1, maxLength: 4 }), {
			minLength: 1,
			maxLength: 3,
		}),
		chunk: fc.integer({ min: 1, max: 5 }),
	});

	it("starts between the sentence start and the Cursor, at most 40 words back, as far as it may", () => {
		fc.assert(
			fc.property(
				timeline,
				fc.nat(),
				fc.integer({ min: 0, max: 120_000 }),
				({ paragraphs, chunk }, seed, waited) => {
					const frames = framesOf(
						paragraphs.map((list) => list.join(" ")),
						chunk,
					);
					const index = seed % frames.length;
					const target = resumeIndex(
						input(frames, index, { stoppedAt: NOW - waited }),
					);
					const start = sentenceBounds(frames, index).from;
					if (waited < RESUME_AFTER_MS || start === index) {
						expect(target).toBeNull();
						return;
					}
					expect(target).not.toBeNull();
					const to = target as number;
					expect(to).toBeGreaterThanOrEqual(start);
					expect(to).toBeLessThan(index);
					expect(wordsBetween(frames, to, index)).toBeLessThanOrEqual(
						RESUME_MAX_WORDS,
					);
					// One Frame further back would cross the start or pass 40 words.
					if (to > start) {
						expect(wordsBetween(frames, to - 1, index)).toBeGreaterThan(
							RESUME_MAX_WORDS,
						);
					}
				},
			),
		);
	});
});
