import { describe, expect, it } from "vitest";
import { buildTimeline, createEngine, createManualClock } from "../src/index";
import { paragraphs } from "./helpers";

/** At 300 wpm a plain word is up for 200 ms, and "two." for 600 ms (a sentence pause of 2). */
function setup(text = "one two. three") {
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(paragraphs(text), {
			wpm: 300,
			sentencePauseMultiplier: 2,
		}),
		settings: { wpm: 300 },
	});
	return { clock, engine };
}

describe("how far the Clock is through the current Frame", () => {
	it("is 0 while paused, before playing and after", () => {
		const { clock, engine } = setup();
		expect(engine.progress).toBe(0);
		engine.play();
		clock.advance(150);
		engine.pause();
		clock.advance(10);
		expect(engine.progress).toBe(0);
	});

	it("grows with the Clock, and starts again on the next Frame", () => {
		const { clock, engine } = setup();
		engine.play();
		clock.advance(50);
		expect(engine.progress).toBeCloseTo(0.25);
		clock.advance(100);
		expect(engine.progress).toBeCloseTo(0.75);
		clock.advance(100);
		expect(engine.index).toBe(1);
		// 50 ms into "two.", which a pause holds for 600 ms.
		expect(engine.progress).toBeCloseTo(50 / 600);
	});

	it("follows a speed change at once", () => {
		const { clock, engine } = setup();
		engine.play();
		clock.advance(50);
		engine.setWpm(600);
		clock.advance(25);
		expect(engine.progress).toBeCloseTo(0.5);
	});

	it("stays at 1 when the Clock has run past the Frame and not ticked yet", () => {
		let time = 0;
		const engine = createEngine({
			clock: { now: () => time, onTick: () => () => {} },
			timeline: buildTimeline(paragraphs("one two"), { wpm: 300 }),
			settings: { wpm: 300 },
		});
		engine.play();
		time = 5000;
		expect(engine.progress).toBe(1);
	});

	it("is 0 once the text has ended", () => {
		const { clock, engine } = setup("one two");
		engine.play();
		clock.advance(10_000);
		expect(engine.playing).toBe(false);
		expect(engine.progress).toBe(0);
	});
});
