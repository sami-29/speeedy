import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
	type Engine,
} from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	createPassageTracker,
	FINISH_MIN_WORDS,
	MAX_PASSAGE_WORDS,
	OFFER_AFTER_MS,
} from "../src/lib/reader/passage.ts";

/** One word every 100 ms, whatever the punctuation: time maths stays plain. */
const STEADY = {
	wpm: 600,
	sentencePauseMultiplier: 0,
	paragraphPauseMultiplier: 1,
	commaAsPause: false,
	smartSpeed: false,
	rampSpanWords: 0,
	sprintEveryWords: 0,
};
const MINUTE = 60_000;

/** A paragraph of `count` words, a sentence of ten words each: `p2w13.` */
function paragraph(id: number, count: number): Document["blocks"][number] {
	const words = Array.from({ length: count }, (_, i) => {
		const word = `p${id}w${i + 1}`;
		return (i + 1) % 10 === 0 || i === count - 1 ? `${word}.` : word;
	});
	return { kind: "paragraph", text: words.join(" "), spans: [] };
}

function documentOf(...sizes: number[]): Document {
	return { version: 1, blocks: sizes.map((size, i) => paragraph(i, size)) };
}

/** 4,000 words in forty paragraphs: more than 6 minutes of reading. */
const big = () => documentOf(...Array(40).fill(100));

function setup(doc: Document) {
	const clock = createManualClock();
	// The tracker keeps its own time, so a pause can last longer than the reading.
	let wall = 0;
	const engine = createEngine({
		clock,
		timeline: buildTimeline(doc, STEADY),
		settings: STEADY,
	});
	const tracker = createPassageTracker({ engine, doc, now: () => wall });
	/** Play for `ms` of reading time, in steps the Engine can follow. */
	const read = (ms: number) => {
		engine.play();
		for (let left = ms; left > 0; left -= 1_000) {
			const step = Math.min(left, 1_000);
			wall += step;
			clock.advance(step);
		}
	};
	const rest = (ms: number) => {
		wall += ms;
	};
	return { engine, tracker, read, rest, clock };
}

const startOf = (engine: Engine, paragraphIndex: number, word = 0) => {
	const frame = engine.timeline.frames.find(
		(each) =>
			each.position.block === paragraphIndex &&
			each.text.startsWith(`p${paragraphIndex}w${word + 1}`),
	);
	if (!frame) throw new Error("no such word");
	return frame.position;
};

describe("when Check yourself is offered on a pause", () => {
	it("is not offered before 3 minutes of playing, and not while words play", () => {
		const { engine, tracker, read } = setup(big());
		read(OFFER_AFTER_MS - 1_000);
		expect(tracker.offer()).toBeUndefined(); // still playing
		engine.pause();
		expect(tracker.offer()).toBeUndefined();
	});

	it("is offered on a pause once 3 minutes of playing have passed", () => {
		const { engine, tracker, read } = setup(big());
		read(OFFER_AFTER_MS);
		expect(tracker.offer()).toBeUndefined(); // playing: never while text plays
		engine.pause();
		expect(tracker.offer()?.kind).toBe("pause");
	});

	it("counts only the time spent playing, across pauses", () => {
		const { engine, tracker, read, rest } = setup(big());
		read(OFFER_AFTER_MS - 5_000);
		engine.pause();
		rest(30 * MINUTE);
		expect(tracker.offer()).toBeUndefined();
		read(5_000);
		engine.pause();
		expect(tracker.offer()?.kind).toBe("pause");
	});

	it("is not offered for a pause that came before any play", () => {
		const { tracker, rest } = setup(documentOf(400, 400));
		rest(60 * MINUTE);
		expect(tracker.offer()).toBeUndefined();
	});
});

describe("a jump elsewhere", () => {
	it("starts a new stretch, with no time and a passage from where it landed", () => {
		const { engine, tracker, read } = setup(big());
		read(2 * MINUTE);
		engine.pause();
		engine.seek(startOf(engine, 20));
		read(OFFER_AFTER_MS - 5_000);
		engine.pause();
		expect(tracker.offer()).toBeUndefined();
		read(5_000);
		engine.pause();
		const offer = tracker.offer();
		expect(offer?.kind).toBe("pause");
		// 3 minutes is more than 1,500 words here, so the passage is the last of them.
		expect(offer?.passage.start.block).toBeGreaterThanOrEqual(20);
		expect(offer?.passage.start.offset).toBe(0);
		expect(JSON.stringify(offer?.passage.blocks)).not.toContain("p19w");
	});

	it("starts a new stretch when the reader skips ahead past what was read", () => {
		const { engine, tracker, read } = setup(big());
		read(2 * MINUTE);
		engine.pause();
		engine.skip("paragraph");
		read(OFFER_AFTER_MS - MINUTE);
		engine.pause();
		expect(tracker.offer()).toBeUndefined();
	});

	it("starts a new stretch while the words are playing", () => {
		const { engine, tracker, read } = setup(big());
		read(2 * MINUTE);
		engine.seek(startOf(engine, 20));
		read(OFFER_AFTER_MS - 5_000);
		engine.pause();
		expect(tracker.offer()).toBeUndefined();
	});

	it("keeps the stretch when the reader only goes back over what they read", () => {
		const { engine, tracker, read } = setup(big());
		read(2 * MINUTE);
		engine.back("sentence");
		engine.backWords(5);
		read(MINUTE);
		engine.pause();
		const offer = tracker.offer();
		// The time before the rewind still counts: it is one stretch.
		expect(offer?.kind).toBe("pause");
	});

	it("keeps the stretch across a pause and a go-ahead on the same word", () => {
		const { engine, tracker, read } = setup(big());
		read(MINUTE);
		engine.pause();
		read(2 * MINUTE);
		engine.pause();
		expect(tracker.offer()?.kind).toBe("pause");
	});

	it("starts again when the reader goes back before where the stretch began", () => {
		const { engine, tracker, read } = setup(big());
		engine.seek(startOf(engine, 20));
		read(2 * MINUTE);
		engine.pause();
		engine.seek(startOf(engine, 0));
		read(MINUTE);
		engine.pause();
		expect(tracker.offer()).toBeUndefined();
	});
});

describe("the passage", () => {
	it("starts at a paragraph and holds exactly what was shown", () => {
		const { engine, tracker, read } = setup(
			documentOf(400, 400, 400, 400, 400),
		);
		engine.seek(startOf(engine, 0, 50)); // mid-paragraph
		read(OFFER_AFTER_MS);
		engine.pause();
		const passage = tracker.offer()?.passage;
		expect(passage?.start).toEqual({ block: 1, offset: 0 });
		expect(passage?.blocks.map((each) => each.text.split(" ")[0])).toEqual([
			"p1w1",
			"p2w1",
			"p3w1",
			"p4w1",
		]);
		// The last block stops at the word on screen, never past it.
		const shown = engine.timeline.frames[engine.index];
		expect(passage?.blocks.at(-1)?.text.endsWith(shown?.text ?? "?")).toBe(
			true,
		);
		expect(passage?.words).toBe(
			passage?.blocks.reduce((sum, b) => sum + b.text.split(" ").length, 0),
		);
	});

	it("starts at the very start of the document when reading began there", () => {
		const { engine, tracker, read } = setup(documentOf(100, 100, 100, 100));
		read(OFFER_AFTER_MS);
		engine.pause();
		const passage = tracker.offer()?.passage;
		expect(passage?.start).toEqual({ block: 0, offset: 0 });
		expect(passage?.words).toBe(400);
	});

	it("is at most the last 1,500 words, from a paragraph", () => {
		const { engine, tracker, read } = setup(documentOf(...Array(80).fill(100)));
		read(10 * MINUTE); // 6,000 words
		engine.pause();
		const passage = tracker.offer()?.passage;
		expect(passage?.words).toBeLessThanOrEqual(MAX_PASSAGE_WORDS);
		expect(passage?.words).toBeGreaterThan(MAX_PASSAGE_WORDS - 100);
		expect(passage?.start.offset).toBe(0);
		// It ends where the reader is.
		const shown = engine.timeline.frames[engine.index];
		expect(passage?.end).toEqual(shown?.end);
	});

	it("counts only the time its own words took when the stretch was longer", () => {
		const { engine, tracker, read } = setup(documentOf(...Array(80).fill(100)));
		read(10 * MINUTE); // 6,000 words, of which the last 1,500 took 2.5 minutes
		engine.pause();
		const played = tracker.offer()?.passage.playedMs ?? 0;
		expect(played / MINUTE).toBeGreaterThan(2.2);
		expect(played / MINUTE).toBeLessThanOrEqual(2.51);
	});

	it("falls back to a sentence start inside one very long paragraph", () => {
		const { engine, tracker, read } = setup(documentOf(5_000));
		read(OFFER_AFTER_MS + 5 * MINUTE); // 4,800 words
		engine.pause();
		const passage = tracker.offer()?.passage;
		expect(passage?.words).toBeLessThanOrEqual(MAX_PASSAGE_WORDS);
		expect(passage?.words).toBeGreaterThan(MAX_PASSAGE_WORDS - 20);
		const first = passage?.blocks[0]?.text.split(" ")[0] ?? "";
		const number = Number(first.replace(/^p0w/, ""));
		// The word before the start ends a sentence.
		expect((number - 1) % 10).toBe(0);
	});

	it("keeps the reader's own text, spaces and all", () => {
		const doc: Document = {
			version: 1,
			blocks: [
				{ kind: "heading", level: 2, text: "A  title", spans: [] },
				{ kind: "paragraph", text: "Hello   there, world.", spans: [] },
			],
		};
		const { engine, tracker, read } = setup(doc);
		read(5_000);
		expect(engine.playing).toBe(false); // the text is over
		const offer = tracker.passage();
		expect(offer?.blocks.map((block) => block.text)).toEqual([
			"A  title",
			"Hello   there, world.",
		]);
	});
});

describe("the finish screen", () => {
	it("offers the button for a passage of at least 200 words, however short the reading", () => {
		const { engine, tracker, read } = setup(documentOf(FINISH_MIN_WORDS));
		read(MINUTE);
		expect(engine.playing).toBe(false);
		const offer = tracker.offer();
		expect(offer?.kind).toBe("finish");
		expect(offer?.passage.words).toBe(FINISH_MIN_WORDS);
	});

	it("does not offer it for a short document", () => {
		const { engine, tracker, read } = setup(documentOf(FINISH_MIN_WORDS - 1));
		read(MINUTE);
		expect(engine.playing).toBe(false);
		expect(tracker.offer()).toBeUndefined();
	});

	it("does not offer it when only a few words were read at the end", () => {
		const { engine, tracker, read } = setup(documentOf(400, 400));
		engine.seek(startOf(engine, 1, 395));
		read(MINUTE);
		expect(tracker.offer()).toBeUndefined();
	});

	it("offers the last 1,500 words of a long text read to the end", () => {
		const { engine, tracker, read } = setup(documentOf(...Array(20).fill(100)));
		read(5 * MINUTE);
		expect(engine.playing).toBe(false);
		const offer = tracker.offer();
		expect(offer?.kind).toBe("finish");
		expect(offer?.passage.words).toBe(MAX_PASSAGE_WORDS);
	});

	it("is no longer offered once the reader plays again", () => {
		const { engine, tracker, read } = setup(documentOf(FINISH_MIN_WORDS));
		read(MINUTE);
		engine.seek({ block: 0, offset: 0 });
		engine.play();
		expect(tracker.offer()).toBeUndefined();
	});
});

describe("two checks in a row", () => {
	it("does not offer again until another 3 minutes have been played", () => {
		const { engine, tracker, read } = setup(documentOf(...Array(50).fill(100)));
		read(OFFER_AFTER_MS);
		engine.pause();
		expect(tracker.offer()?.kind).toBe("pause");
		tracker.checked();
		expect(tracker.offer()).toBeUndefined();
		read(OFFER_AFTER_MS - 5_000);
		engine.pause();
		expect(tracker.offer()).toBeUndefined();
		read(5_000);
		engine.pause();
		expect(tracker.offer()?.kind).toBe("pause");
	});

	it("takes the second passage from after the first, from a paragraph", () => {
		const { engine, tracker, read } = setup(documentOf(...Array(50).fill(100)));
		read(OFFER_AFTER_MS);
		engine.pause();
		const first = tracker.offer()?.passage;
		tracker.checked();
		read(OFFER_AFTER_MS);
		engine.pause();
		const second = tracker.offer()?.passage;
		expect(first).toBeDefined();
		expect(second).toBeDefined();
		const firstEnd = first?.end.block ?? 0;
		expect(second?.start.block).toBeGreaterThanOrEqual(firstEnd);
		expect(second?.start.offset).toBe(0);
		expect(second?.words).toBeLessThanOrEqual(MAX_PASSAGE_WORDS);
	});

	it("does not offer the finish button twice for the same last words", () => {
		const { engine, tracker, read } = setup(documentOf(FINISH_MIN_WORDS));
		read(MINUTE);
		expect(tracker.offer()?.kind).toBe("finish");
		tracker.checked();
		expect(tracker.offer()).toBeUndefined();
		expect(engine.playing).toBe(false);
	});
});

describe("counting the offer", () => {
	it("counts a passage once, however often the reader pauses in it", () => {
		const { engine, tracker, read } = setup(big());
		read(MINUTE);
		engine.pause();
		expect(tracker.countOffer()).toBe(false); // nothing on offer yet
		read(OFFER_AFTER_MS);
		expect(tracker.countOffer()).toBe(false); // never while words play
		engine.pause();
		expect(tracker.countOffer()).toBe(true);
		expect(tracker.countOffer()).toBe(false);
		read(MINUTE);
		engine.pause();
		expect(tracker.offer()).toBeDefined();
		expect(tracker.countOffer()).toBe(false);
	});

	it("does not count the finish screen after a pause in the same passage", () => {
		const { engine, tracker, read } = setup(documentOf(...Array(25).fill(100)));
		read(OFFER_AFTER_MS);
		engine.pause();
		expect(tracker.countOffer()).toBe(true);
		read(5 * MINUTE);
		expect(tracker.offer()?.kind).toBe("finish");
		expect(tracker.countOffer()).toBe(false);
	});

	it("counts again after a check and after a jump away", () => {
		const { engine, tracker, read } = setup(big());
		read(OFFER_AFTER_MS);
		engine.pause();
		expect(tracker.countOffer()).toBe(true);
		tracker.checked();
		read(OFFER_AFTER_MS);
		engine.pause();
		expect(tracker.countOffer()).toBe(true);
		engine.seek(startOf(engine, 0, 0));
		read(OFFER_AFTER_MS);
		engine.pause();
		expect(tracker.countOffer()).toBe(true);
	});
});

describe("what the tracker follows", () => {
	it("stops following when disposed", () => {
		const { engine, tracker, read } = setup(big());
		tracker.dispose();
		read(OFFER_AFTER_MS);
		engine.pause();
		expect(tracker.offer()).toBeUndefined();
	});

	it("works on text in any script and direction", () => {
		const doc: Document = {
			version: 1,
			blocks: [
				{
					kind: "paragraph",
					text: Array.from({ length: 250 }, () => "مرحبا بالعالم").join(" "),
					spans: [],
				},
			],
		};
		const { engine, tracker, read } = setup(doc);
		read(2 * MINUTE);
		expect(engine.playing).toBe(false);
		const offer = tracker.offer();
		expect(offer?.kind).toBe("finish");
		expect(offer?.passage.words).toBe(500);
		expect(offer?.passage.blocks[0]?.text.startsWith("مرحبا بالعالم")).toBe(
			true,
		);
	});
});
