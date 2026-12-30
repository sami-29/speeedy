import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
	type Frame,
} from "@speeedy/engine";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	RESUME_AFTER_MS,
	type ResumeInput,
	resumeIndex,
} from "../src/lib/reader/resume.ts";

// Attacks on where reading starts after a pause (ticket 144). Expected places come from the
// ticket and the spec ("the start of the sentence, at most 40 words back"), worked out from
// the raw text by hand: the offset of the sentence's first character, never from the code.

const NOW = 1_800_000_000_000;

const doc = (...texts: string[]): Document => ({
	version: 1,
	blocks: texts.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

const framesOf = (
	document: Document,
	chunkSize = 1,
	language = "en",
): Frame[] =>
	buildTimeline(document, { wpm: 300, chunkSize }, { language }).frames;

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

/** `n` words `a1 … an`, the last ending in a full stop. */
const sentence = (prefix: string, n: number) =>
	`${Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join(" ")}.`;

describe("the 40-word limit, by an independent count", () => {
	// One sentence of `before + 1 + 5` words; the Cursor is on word `before + 1`.
	const cases: [before: number, back: number][] = [
		[0, 0],
		[1, 1],
		[39, 39],
		[40, 40], // exactly 40 before the Cursor: the sentence start is 40 words back
		[41, 40], // one more: 40 back, not the start
		[400, 40],
	];
	for (const [before, back] of cases) {
		it(`${before} words before the Cursor goes ${back} back`, () => {
			const text = sentence("w", before + 6);
			const frames = framesOf(doc(text));
			const cursor = before; // frame index = word index with one word per Frame
			const target = resumeIndex(input(frames, cursor));
			if (back === 0) {
				expect(target).toBeNull();
				return;
			}
			// Word `k` (1-based) starts at the offset where "wk" first appears in the text.
			const wanted = text.indexOf(`w${before + 1 - back} `);
			expect(target).not.toBeNull();
			expect(frames[target as number]?.position.offset).toBe(wanted);
		});
	}

	for (const chunk of [3, 5]) {
		for (const before of [39, 40, 41, 400]) {
			it(`${chunk} words per flash, ${before} words before the Cursor: never more than 40 back, never short of the limit by a whole flash`, () => {
				const text = sentence("w", before + chunk * 2 + 1);
				const frames = framesOf(doc(text), chunk);
				// The Cursor is the first Frame that starts at or after word `before + 1`.
				const startOfCursor = text.indexOf(`w${before + 1} `);
				let cursor = frames.findIndex(
					(frame) => frame.position.offset >= startOfCursor,
				);
				if (cursor < 0) cursor = frames.length - 1;
				const cursorWord = Number(
					/^w(\d+)/.exec(frames[cursor]?.text ?? "")?.[1],
				);
				const target = resumeIndex(input(frames, cursor));
				const targetWord = Number(
					/^w(\d+)/.exec(frames[target ?? cursor]?.text ?? "")?.[1],
				);
				const wordsBack = cursorWord - targetWord;
				expect(wordsBack).toBeLessThanOrEqual(40);
				if (cursorWord - 1 > 40) {
					// More than 40 before the Cursor: it must come within one flash of 40.
					expect(wordsBack).toBeGreaterThan(40 - chunk);
				} else if (cursorWord > 1) {
					expect(targetWord).toBe(1); // the whole sentence fits: its start
				} else {
					expect(target).toBeNull();
				}
			});
		}
	}
});

describe("properties over any text", () => {
	// A paragraph is a list of sentences; each has 1 to 120 words and ends in . ! or ?.
	const sentenceArb = fc
		.tuple(
			fc.integer({ min: 1, max: 120 }),
			fc.constantFrom(".", "!", "?", '."', "?)"),
		)
		.map(([n, end]) => ({ n, end }));
	const paragraphArb = fc.array(sentenceArb, { minLength: 1, maxLength: 4 });

	it("lands inside the Cursor's own sentence, at its start or 40 words back, never forward", () => {
		fc.assert(
			fc.property(
				fc.array(paragraphArb, { minLength: 1, maxLength: 3 }),
				fc.constantFrom(1, 2, 3, 5),
				fc.nat(),
				(paragraphs, chunk, pick) => {
					const blocks = paragraphs.map((sentences) =>
						sentences
							.map(({ n, end }, s) => {
								const words = Array.from({ length: n }, (_, i) => `s${s}x${i}`);
								return `${words.join(" ")}${end}`;
							})
							.join(" "),
					);
					const frames = framesOf(doc(...blocks), chunk);
					const index = pick % frames.length;
					const target = resumeIndex(input(frames, index));
					if (target === null) return true;
					const at = frames[index] as Frame;
					const to = frames[target] as Frame;
					// Back, in the same block, in the same sentence, within 40 words.
					expect(target).toBeLessThan(index);
					expect(to.position.block).toBe(at.position.block);
					const between = frames
						.slice(target, index)
						.reduce((sum, frame) => sum + frame.words, 0);
					expect(between).toBeLessThanOrEqual(40);
					const sentenceOf = (f: Frame) => /^s(\d+)x/.exec(f.text)?.[1];
					expect(sentenceOf(to)).toBe(sentenceOf(at));
					return true;
				},
			),
			{ numRuns: 200 },
		);
	});

	it("moves exactly when the wait is at least 30 s and the Cursor is not a sentence start", () => {
		const frames = framesOf(doc("One two three. Four five six seven. Eight."));
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: frames.length - 1 }),
				fc.integer({ min: -100_000, max: 200_000 }),
				(index, waited) => {
					const target = resumeIndex(
						input(frames, index, { stoppedAt: NOW - waited }),
					);
					const starts = [0, 3, 7]; // One, Four, Eight.
					const expectMove = waited >= 30_000 && !starts.includes(index);
					expect(target !== null).toBe(expectMove);
					return true;
				},
			),
			{ numRuns: 300 },
		);
	});
});

describe("the clock", () => {
	const frames = framesOf(doc("One two three. Four five six seven."));
	const six = 5;

	it("29,999 ms stays, 30,000 ms goes, 30,001 ms goes", () => {
		expect(
			resumeIndex(input(frames, six, { stoppedAt: NOW - 29_999 })),
		).toBeNull();
		expect(resumeIndex(input(frames, six, { stoppedAt: NOW - 30_000 }))).toBe(
			3,
		);
		expect(resumeIndex(input(frames, six, { stoppedAt: NOW - 30_001 }))).toBe(
			3,
		);
	});

	it("a saved time in the future does nothing", () => {
		expect(
			resumeIndex(input(frames, six, { stoppedAt: NOW + 31_000 })),
		).toBeNull();
		expect(
			resumeIndex(input(frames, six, { stoppedAt: Number.MAX_SAFE_INTEGER })),
		).toBeNull();
	});

	it("a time that is not a number does nothing", () => {
		for (const stoppedAt of [Number.NaN, Number.POSITIVE_INFINITY, -5, 0]) {
			expect(resumeIndex(input(frames, six, { stoppedAt }))).toBeNull();
		}
		expect(resumeIndex(input(frames, six, { now: Number.NaN }))).toBeNull();
		expect(
			resumeIndex(input(frames, six, { now: Number.POSITIVE_INFINITY })),
		).toBeNull();
	});

	it("a Cursor outside the Timeline does nothing", () => {
		for (const index of [-1, frames.length, 1.5, Number.NaN]) {
			expect(resumeIndex(input(frames, index))).toBeNull();
		}
		expect(resumeIndex(input([], 0))).toBeNull();
	});
});

describe("shapes of text", () => {
	it("a text with no punctuation goes 40 words back, not to the start of the block", () => {
		const text = Array.from({ length: 200 }, (_, i) => `p${i + 1}`).join(" ");
		const frames = framesOf(doc(text));
		const target = resumeIndex(input(frames, 150));
		expect(frames[target as number]?.text).toBe("p111");
	});

	it("one-word blocks, headings and list items are sentence starts: nothing moves", () => {
		const document: Document = {
			version: 1,
			blocks: [
				{ kind: "heading", level: 1, text: "Title", spans: [] },
				{ kind: "paragraph", text: "Alpha", spans: [] },
				{ kind: "list-item", depth: 0, ordered: false, text: "one", spans: [] },
				{ kind: "list-item", depth: 0, ordered: false, text: "two", spans: [] },
				{ kind: "paragraph", text: "Omega", spans: [] },
			] as Document["blocks"],
		};
		const frames = framesOf(document);
		for (let i = 0; i < frames.length; i++) {
			expect(resumeIndex(input(frames, i))).toBeNull();
		}
	});

	it("the first word and the last word of a text", () => {
		const frames = framesOf(doc("One two three. Four five six."));
		expect(resumeIndex(input(frames, 0))).toBeNull();
		// The last word goes to the start of its sentence, not to the first sentence.
		expect(resumeIndex(input(frames, frames.length - 1))).toBe(3);
	});

	it("a closing quote or bracket after the full stop still ends the sentence", () => {
		const frames = framesOf(
			doc('He said "go home." Then he left. (It ended.) Fin here now.'),
		);
		const at = (t: string) => frames.findIndex((f) => f.text === t);
		expect(resumeIndex(input(frames, at("left.")))).toBe(at("Then"));
		expect(resumeIndex(input(frames, at("here")))).toBe(at("Fin"));
	});

	it("decimals and a dotted number do not end a sentence", () => {
		const frames = framesOf(
			doc("The price rose 3.5 percent in v1.2 today. Next one."),
		);
		const at = (t: string) => frames.findIndex((f) => f.text === t);
		expect(resumeIndex(input(frames, at("today.")))).toBe(0);
	});

	it("Arabic: the Arabic question mark and full stop end a sentence", () => {
		const text = "هذه جملة أولى. هل هذه جملة ثانية؟ نعم هذه جملة ثالثة هنا.";
		const frames = framesOf(doc(text), 1, "ar");
		const third = frames.findIndex((f) => f.text === "ثالثة");
		const target = resumeIndex(input(frames, third));
		expect(frames[target as number]?.position.offset).toBe(text.indexOf("نعم"));
		const second = frames.findIndex((f) => f.text === "ثانية؟");
		const target2 = resumeIndex(input(frames, second));
		expect(frames[target2 as number]?.position.offset).toBe(text.indexOf("هل"));
	});

	it("Hebrew: goes to the first word of the sentence", () => {
		const text = "זה משפט ראשון. זה משפט שני עם כמה מילים. זה השלישי.";
		const frames = framesOf(doc(text), 1, "he");
		const cursor = frames.findIndex((f) => f.text === "כמה");
		const target = resumeIndex(input(frames, cursor));
		expect(frames[target as number]?.position.offset).toBe(
			text.indexOf("זה משפט שני"),
		);
	});

	it("Japanese: the ideographic full stop ends a sentence, and the start is a real offset", () => {
		const text =
			"今日は天気がとても良いです。明日は雨が降るでしょう。週末は晴れます。";
		const frames = framesOf(doc(text), 1, "ja");
		// Whatever the words are, a Frame in the second sentence goes to its first character.
		const second = frames.findIndex(
			(f) => f.position.offset > text.indexOf("明日") + 2,
		);
		expect(second).toBeGreaterThan(0);
		const target = resumeIndex(input(frames, second));
		expect(frames[target as number]?.position.offset).toBe(
			text.indexOf("明日"),
		);
	});

	it("Urdu: the Urdu full stop ends a sentence", () => {
		const text = "یہ پہلا جملہ ہے۔ یہ دوسرا جملہ بہت چھوٹا ہے۔ تیسرا یہاں ہے۔";
		const frames = framesOf(doc(text), 1, "ur");
		const cursor = frames.findIndex((f) => f.text === "بہت");
		const target = resumeIndex(input(frames, cursor));
		expect(frames[target as number]?.position.offset).toBe(
			text.indexOf("یہ دوسرا"),
		);
	});

	it("Hindi: the danda ends a sentence", () => {
		const text = "यह पहला वाक्य है। यह दूसरा वाक्य बहुत छोटा है। तीसरा यहाँ है।";
		const frames = framesOf(doc(text), 1, "hi");
		const cursor = frames.findIndex((f) => f.text === "बहुत");
		const target = resumeIndex(input(frames, cursor));
		expect(frames[target as number]?.position.offset).toBe(
			text.indexOf("यह दूसरा"),
		);
	});
});

describe("the same sentences as the rewind key (story 37)", () => {
	// Where the rule goes is where one sentence rewind from the end of the sentence goes: the
	// start of the sentence the Cursor is in, found by the rewind's own sentence starts. A text
	// with Dr., e.g. and U.S. splits where the rewind splits, so the two never disagree.
	const TEXT =
		"Dr. Smith went to the U.S. on Tuesday. He said so, e.g. to the press. Then it ended! Fin?";
	it("agrees with the rewind on every Frame of a text with abbreviations", () => {
		const document = doc(TEXT);
		const engine = createEngine({
			clock: createManualClock(),
			document,
			settings: { wpm: 300 },
		});
		const frames = engine.timeline.frames;
		for (let index = 0; index < frames.length; index++) {
			engine.seek((frames[index] as Frame).position);
			engine.back("sentence");
			const rewound = engine.index;
			const target = resumeIndex(input(frames, index));
			// On a start the rewind goes to the start before; the rule stays put.
			expect(target ?? index).toBe(target === null ? index : rewound);
			if (target === null) expect(rewound).toBeLessThanOrEqual(index);
		}
	});
});

describe("a very long text", () => {
	it("is quick on 300,000 words with no punctuation", () => {
		const text = Array.from({ length: 300_000 }, (_, i) => `w${i}`).join(" ");
		const frames = framesOf(doc(text));
		const started = performance.now();
		const target = resumeIndex(input(frames, 200_000));
		expect(performance.now() - started).toBeLessThan(200);
		expect(target).toBe(200_000 - 40);
	});
});
