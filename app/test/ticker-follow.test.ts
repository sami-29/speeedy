import type { Document } from "@speeedy/contracts";
import {
	createEngine,
	createManualClock,
	type EngineSettings,
} from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import { followClock } from "../src/lib/reader/ticker/follow.ts";

const DOCUMENT: Document = {
	version: 1,
	blocks: [{ kind: "paragraph", text: "alpha beta. gamma delta", spans: [] }],
};

/** At 300 wpm a plain word is up for 200 ms, and "beta." for 600 ms. */
function setup(
	options: { still?: boolean; settings?: Partial<EngineSettings> } = {},
) {
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		document: DOCUMENT,
		settings: { wpm: 300, sentencePauseMultiplier: 2, ...options.settings },
	});
	const drawn: [number, number][] = [];
	const stop = followClock(
		engine,
		clock,
		(index, progress) => {
			drawn.push([index, Math.round(progress * 100) / 100]);
		},
		{ still: options.still ?? false },
	);
	const last = () => drawn.at(-1);
	return { clock, engine, drawn, last, stop };
}

describe("the Ticker follows the Engine's Clock", () => {
	it("draws the current word at once, at its start", () => {
		const { drawn } = setup();
		expect(drawn).toEqual([[0, 0]]);
	});

	it("moves with every tick of the Clock while playing", () => {
		const { clock, engine, last } = setup();
		engine.play();
		clock.advance(50);
		expect(last()).toEqual([0, 0.25]);
		clock.advance(100);
		expect(last()).toEqual([0, 0.75]);
		clock.advance(150);
		expect(last()).toEqual([1, 0.17]);
	});

	it("slows through a pause: a punctuated word takes three times as long to pass", () => {
		const { clock, engine, last } = setup();
		engine.play();
		clock.advance(200);
		clock.advance(300);
		expect(last()).toEqual([1, 0.5]);
	});

	it("runs faster at a higher speed, from where it is", () => {
		const { clock, engine, last } = setup();
		engine.play();
		clock.advance(50);
		engine.setWpm(600);
		clock.advance(50);
		expect(last()).toEqual([0, 0.75]);
	});

	it("moves only on the Clock: a Clock that stands still leaves the strip where it is", async () => {
		const { clock, engine, drawn } = setup();
		engine.play();
		const count = drawn.length;
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(drawn.length).toBe(count);
		// The Engine's own tick and the Ticker's.
		expect(clock.listeners).toBe(2);
	});

	it("stops on Pause at the start of the word, and lets go of the Clock", () => {
		const { clock, engine, drawn, last } = setup();
		engine.play();
		clock.advance(150);
		engine.pause();
		expect(last()).toEqual([0, 0]);
		const count = drawn.length;
		clock.advance(500);
		expect(drawn.length).toBe(count);
		expect(clock.listeners).toBe(0);
	});

	it("redraws on a rewind or a seek while paused", () => {
		const { engine, last } = setup();
		engine.seek({ block: 0, offset: 12 });
		expect(last()).toEqual([2, 0]);
		engine.backWords(1);
		expect(last()).toEqual([1, 0]);
	});

	it("takes up a play that had already started", () => {
		const clock = createManualClock();
		const engine = createEngine({
			clock,
			document: DOCUMENT,
			settings: { wpm: 300 },
		});
		engine.play();
		const drawn: number[] = [];
		followClock(engine, clock, (_, progress) => drawn.push(progress));
		clock.advance(100);
		expect(drawn.at(-1)).toBeCloseTo(0.5);
	});

	it("steps from word to word, with no motion between, when motion is to be reduced", () => {
		const { clock, engine, drawn } = setup({ still: true });
		engine.play();
		clock.advance(100);
		clock.advance(150);
		engine.pause();
		expect(drawn.every(([, progress]) => progress === 0)).toBe(true);
		expect([...new Set(drawn.map(([index]) => index))]).toEqual([0, 1]);
	});

	it("draws nothing after it stops", () => {
		const { clock, engine, drawn, stop } = setup();
		engine.play();
		stop();
		const count = drawn.length;
		clock.advance(250);
		engine.pause();
		expect(drawn.length).toBe(count);
		expect(clock.listeners).toBe(0);
	});
});
