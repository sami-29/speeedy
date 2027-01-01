import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
	type Engine,
} from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import { trackPauses } from "../src/lib/reader/pauses.ts";

const document: Document = {
	version: 1,
	blocks: [
		{
			kind: "paragraph",
			text: "One two three. Four five six seven eight. Nine ten.",
			spans: [],
		},
	],
};

const START = 1_800_000_000_000;

function setup(stoppedAt: number | null = null) {
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(document, { wpm: 300 }),
	});
	let time = START;
	const goTo = (word: string) => {
		const frame = engine.timeline.frames.find((f) => f.text === word);
		if (!frame) throw new Error(`no Frame "${word}"`);
		engine.seek(frame.position);
	};
	// Opened on "seven", as a text is opened on its saved Position before the tracker starts.
	goTo("seven");
	const pauses = trackPauses({ engine, now: () => time, stoppedAt });
	const wait = (ms: number) => {
		time += ms;
	};
	const on = { enabled: true, training: false };
	return { engine, clock, pauses, wait, goTo, on, now: () => time };
}

const word = (engine: Engine) => engine.frame?.text;

/** Play for a moment, then pause: the pause time is now. */
function playAndPause(engine: Engine) {
	engine.play();
	engine.pause();
}

describe("the pause tracker", () => {
	it("goes back after a pause of 30 seconds, before playing", () => {
		const { engine, pauses, wait, on } = setup();
		playAndPause(engine);
		wait(30_000);
		expect(pauses.beforePlay(on)).toBe(true);
		expect(word(engine)).toBe("Four");
		expect(engine.playing).toBe(false);
	});

	it("stays after a pause of 29 seconds", () => {
		const { engine, pauses, wait, on } = setup();
		playAndPause(engine);
		wait(29_999);
		expect(pauses.beforePlay(on)).toBe(false);
		expect(word(engine)).toBe("seven");
	});

	it("moves once: a second start after a cancelled countdown does not go back again", () => {
		const long = Array.from({ length: 100 }, (_, i) => `w${i + 1}`).join(" ");
		const clock = createManualClock();
		const engine = createEngine({
			clock,
			timeline: buildTimeline(
				{
					version: 1,
					blocks: [{ kind: "paragraph", text: `${long}.`, spans: [] }],
				},
				{ wpm: 300 },
			),
		});
		const w = (name: string) =>
			engine.timeline.frames.find((f) => f.text === name)?.position ?? {
				block: 0,
				offset: 0,
			};
		engine.seek(w("w91"));
		let time = START;
		const pauses = trackPauses({ engine, now: () => time, stoppedAt: START });
		time += 60_000;
		expect(pauses.beforePlay({ enabled: true, training: false })).toBe(true);
		expect(word(engine)).toBe("w51");
		time += 60_000;
		expect(pauses.beforePlay({ enabled: true, training: false })).toBe(false);
		expect(word(engine)).toBe("w51");
	});

	it("does not take its own move for the reader moving", () => {
		const { engine, pauses, wait, on } = setup();
		playAndPause(engine);
		wait(60_000);
		const seeks: string[] = [];
		engine.on("seek", ({ position }) => seeks.push(JSON.stringify(position)));
		pauses.beforePlay(on);
		expect(seeks).toHaveLength(1);
		expect(pauses.moved).toBe(false);
	});

	it("does nothing after the reader moved during the pause", () => {
		const { engine, pauses, wait, goTo, on } = setup();
		playAndPause(engine);
		goTo("six");
		wait(60_000);
		expect(pauses.beforePlay(on)).toBe(false);
		expect(word(engine)).toBe("six");
	});

	it("forgets a move once reading starts again", () => {
		const { engine, pauses, wait, goTo, on } = setup();
		playAndPause(engine);
		goTo("six");
		engine.play();
		goTo("seven");
		engine.pause();
		wait(30_000);
		expect(pauses.beforePlay(on)).toBe(true);
		expect(word(engine)).toBe("Four");
	});

	it("uses the saved Position's time for a text opened again", () => {
		const { engine, pauses, on } = setup(START - 45_000);
		expect(pauses.beforePlay(on)).toBe(true);
		expect(word(engine)).toBe("Four");
	});

	it("does not take opening the text on its Position for the reader moving", () => {
		const { pauses } = setup(START - 45_000);
		expect(pauses.moved).toBe(false);
	});

	it("does nothing on a text opened again with no saved time", () => {
		const { engine, pauses, wait, on } = setup(null);
		wait(120_000);
		expect(pauses.beforePlay(on)).toBe(false);
		expect(word(engine)).toBe("seven");
	});

	it("does nothing in Training or with the switch off", () => {
		const { engine, pauses, wait } = setup();
		playAndPause(engine);
		wait(60_000);
		expect(pauses.beforePlay({ enabled: true, training: true })).toBe(false);
		expect(pauses.beforePlay({ enabled: false, training: false })).toBe(false);
		expect(word(engine)).toBe("seven");
	});

	it("does nothing when the clock went back during the pause", () => {
		const { engine, pauses, wait, on } = setup();
		playAndPause(engine);
		wait(-3_600_000);
		expect(pauses.beforePlay(on)).toBe(false);
		expect(word(engine)).toBe("seven");
	});

	it("does nothing while playing", () => {
		const { engine, pauses, on } = setup(START - 45_000);
		engine.play();
		expect(pauses.beforePlay(on)).toBe(false);
		expect(word(engine)).toBe("seven");
	});

	it("does nothing after the end, where Play starts the text over", () => {
		const { engine, clock, pauses, wait, goTo, on } = setup();
		goTo("ten.");
		engine.play();
		clock.advance(60_000);
		expect(engine.playing).toBe(false);
		wait(60_000);
		expect(pauses.beforePlay(on)).toBe(false);
		expect(word(engine)).toBe("ten.");
	});

	describe("a move that Sync made", () => {
		it("is not the reader moving, and the pause counts from its saved time", () => {
			const { engine, pauses, now, on } = setup();
			playAndPause(engine);
			const six = engine.timeline.frames.find((f) => f.text === "six");
			pauses.moveTo(six?.position ?? { block: 0, offset: 0 }, now() - 40_000);
			expect(word(engine)).toBe("six");
			expect(pauses.moved).toBe(false);
			expect(pauses.beforePlay(on)).toBe(true);
			expect(word(engine)).toBe("Four");
		});

		it("replaces a place the reader chose before it", () => {
			const { engine, pauses, now, goTo, on } = setup();
			playAndPause(engine);
			goTo("three.");
			const six = engine.timeline.frames.find((f) => f.text === "six");
			pauses.moveTo(six?.position ?? { block: 0, offset: 0 }, now() - 40_000);
			expect(pauses.beforePlay(on)).toBe(true);
			expect(word(engine)).toBe("Four");
		});

		it("stays when its saved time is recent", () => {
			const { engine, pauses, now, wait, on } = setup();
			playAndPause(engine);
			wait(120_000);
			const six = engine.timeline.frames.find((f) => f.text === "six");
			pauses.moveTo(six?.position ?? { block: 0, offset: 0 }, now() - 5_000);
			expect(pauses.beforePlay(on)).toBe(false);
			expect(word(engine)).toBe("six");
		});

		it("is undone by Go back, which is the reader moving", () => {
			const { engine, pauses, now, goTo, on } = setup();
			playAndPause(engine);
			const six = engine.timeline.frames.find((f) => f.text === "six");
			pauses.moveTo(six?.position ?? { block: 0, offset: 0 }, now() - 40_000);
			goTo("seven");
			expect(pauses.moved).toBe(true);
			expect(pauses.beforePlay(on)).toBe(false);
			expect(word(engine)).toBe("seven");
		});
	});

	it("stops listening once disposed", () => {
		const { engine, pauses, goTo } = setup();
		pauses.dispose();
		playAndPause(engine);
		goTo("six");
		expect(pauses.moved).toBe(false);
	});
});
