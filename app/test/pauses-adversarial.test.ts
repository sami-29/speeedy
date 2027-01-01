import type { Document, Position } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
	createSessionTracker,
	createSpeechClock,
	type Engine,
	type SessionRecord,
} from "@speeedy/engine";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createListener } from "../src/lib/reader/listen/listener.ts";
import type {
	Speaker,
	SpeakHandlers,
	SpeakJob,
} from "../src/lib/reader/listen/speaker.ts";
import { trackPauses } from "../src/lib/reader/pauses.ts";

// Attacks on the pause tracker (ticket 144) with a real Engine: things that happen during a
// long pause that are not the reader moving, Timelines rebuilt under the Cursor, Play pressed
// at odd moments, Listen's voice, and what Stats count. Expected places come from the text.

const START = 1_800_000_000_000;
const on = { enabled: true, training: false };

const para = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

/** `n` words `w1 … wn`, a full stop on every `every`-th word. */
const words = (n: number, every = n) =>
	Array.from({ length: n }, (_, i) => {
		const end = (i + 1) % every === 0 || i === n - 1 ? "." : "";
		return `w${i + 1}${end}`;
	}).join(" ");

function open(text: string, settings: Record<string, unknown> = {}) {
	const document = para(text);
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		document,
		settings: { wpm: 300, ...settings },
	});
	let time = START;
	const pauses = trackPauses({ engine, now: () => time, stoppedAt: null });
	const goTo = (word: string) => {
		const frame = engine.timeline.frames.find(
			(f) => f.text.split(" ")[0]?.replace(/[.!?]+$/, "") === word,
		);
		if (!frame) throw new Error(`no Frame starting "${word}"`);
		engine.seek(frame.position);
	};
	return {
		document,
		engine,
		clock,
		pauses,
		goTo,
		wait: (ms: number) => {
			time += ms;
		},
		setTime: (value: number) => {
			time = value;
		},
		now: () => time,
	};
}

/** Pause "now" after a moment of play, so a pause time is recorded. */
function stopHere(engine: Engine) {
	engine.play();
	engine.pause();
}

/** The number of the first word of the Cursor's Frame: `w42` is 42. */
const cursorWord = (engine: Engine) =>
	Number(/^w(\d+)/.exec(engine.frame?.text ?? "")?.[1]);

describe("a long pause with things happening that are not the reader moving", () => {
	const TEXT = `${words(8)} ${words(60)} ${words(6)}`;

	it("a change of speed during the pause is not a move", () => {
		const t = open(TEXT);
		t.goTo("w5");
		stopHere(t.engine);
		t.engine.setWpm(600);
		t.engine.updateSettings({ wpm: 450 });
		expect(t.pauses.moved).toBe(false);
		t.wait(60_000);
		expect(t.pauses.beforePlay(on)).toBe(true);
		expect(t.engine.frame?.text).toBe("w1");
	});

	it("words per flash changing during the pause, then Play: the sentence start, not a stale index", () => {
		const t = open(TEXT);
		t.goTo("w6");
		stopHere(t.engine);
		for (const chunkSize of [3, 1, 5, 2]) {
			t.engine.updateSettings({ chunkSize });
		}
		expect(t.pauses.moved).toBe(false);
		t.wait(31_000);
		expect(t.pauses.beforePlay(on)).toBe(true);
		// The first sentence is w1..w8: its start is the first Frame.
		expect(cursorWord(t.engine)).toBe(1);
	});

	it("words per flash changing before a long sentence's cap is applied still goes 40 words back", () => {
		const t = open(words(120));
		t.goTo("w100");
		stopHere(t.engine);
		t.engine.updateSettings({ chunkSize: 4 });
		t.wait(31_000);
		t.pauses.beforePlay(on);
		const back = 100 - cursorWord(t.engine);
		expect(back).toBeLessThanOrEqual(40);
		expect(back).toBeGreaterThan(36);
	});

	it("a Timeline replaced by the worker during the pause lands on the right sentence", () => {
		const t = open(TEXT);
		t.goTo("w20");
		stopHere(t.engine);
		// The worker's answer: the same text built with 5 words per flash.
		t.engine.replaceTimeline(
			buildTimeline(t.document, { wpm: 300, chunkSize: 5 }),
			{ chunkSize: 5 },
		);
		expect(t.pauses.moved).toBe(false);
		t.wait(45_000);
		t.pauses.beforePlay(on);
		// w20 is in the second sentence, so its start. The first starts with w1 too.
		expect(t.engine.frame?.position).toEqual({ block: 0, offset: 25 });
		expect(cursorWord(t.engine)).toBe(1);
	});

	it("a Timeline replaced with fewer Frames than the old index does not throw or jump forward", () => {
		const t = open(words(80));
		t.goTo("w70");
		stopHere(t.engine);
		t.engine.replaceTimeline(
			buildTimeline(t.document, { wpm: 300, chunkSize: 10 }),
			{ chunkSize: 10 },
		);
		t.wait(45_000);
		const before = t.engine.index;
		t.pauses.beforePlay(on);
		expect(t.engine.index).toBeLessThanOrEqual(before);
		expect(t.engine.frame).toBeDefined();
	});

	it("a seek the engine makes for a rebuild is not the reader moving, over random settings", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.record({
						chunkSize: fc.integer({ min: 1, max: 10 }),
						wpm: fc.integer({ min: 100, max: 1500 }),
						commaAsPause: fc.boolean(),
						smartSpeed: fc.boolean(),
					}),
					{ minLength: 1, maxLength: 6 },
				),
				fc.integer({ min: 1, max: 100 }),
				(changes, wordNumber) => {
					const t = open(words(100));
					t.goTo(`w${wordNumber}`);
					stopHere(t.engine);
					for (const patch of changes) t.engine.updateSettings(patch);
					expect(t.pauses.moved).toBe(false);
					t.wait(30_000);
					const at = cursorWord(t.engine);
					t.pauses.beforePlay(on);
					const target = cursorWord(t.engine);
					expect(target).toBeLessThanOrEqual(at);
					expect(at - target).toBeLessThanOrEqual(40);
					if (at <= 41) expect(target).toBe(1);
					else expect(at - target).toBeGreaterThan(30);
					return true;
				},
			),
			{ numRuns: 100 },
		);
	});

	it("opening and closing settings, and a Sync pass that changes nothing, leave the pause alone", () => {
		const t = open(TEXT);
		t.goTo("w6");
		stopHere(t.engine);
		// A Sync pass that changes nothing: moveTo is never called. A pass that brings the
		// Position that is already here counts from the saved time, which is the pause time.
		t.wait(10_000);
		const here = t.engine.position as Position;
		t.pauses.moveTo(here, t.now() - 10_000);
		expect(t.pauses.moved).toBe(false);
		expect(t.engine.frame?.text).toBe("w6");
		t.wait(21_000);
		expect(t.pauses.beforePlay(on)).toBe(true);
		expect(t.engine.frame?.text).toBe("w1");
	});
});

describe("the clock", () => {
	const TEXT = words(10, 5);

	it("the clock going back, then forward, counts the wall clock from the pause", () => {
		const t = open(TEXT);
		t.goTo("w3");
		stopHere(t.engine);
		const stopped = t.now();
		t.setTime(stopped - 3_600_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
		t.setTime(stopped + 30_000);
		expect(t.pauses.beforePlay(on)).toBe(true);
		expect(t.engine.frame?.text).toBe("w1");
	});

	it("a saved time in the future (Sync from a device whose clock is ahead) never moves", () => {
		const t = open(TEXT);
		t.goTo("w3");
		stopHere(t.engine);
		t.pauses.moveTo(t.engine.position as Position, t.now() + 86_400_000);
		t.wait(31_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
		expect(t.engine.frame?.text).toBe("w3");
	});

	it("a Sync move saved exactly 30,000 ms ago goes back, 29,999 ms does not", () => {
		const a = open(TEXT);
		a.goTo("w1");
		stopHere(a.engine);
		a.pauses.moveTo(
			a.engine.timeline.frames[3]?.position as Position,
			a.now() - 29_999,
		);
		expect(a.pauses.beforePlay(on)).toBe(false);

		const b = open(TEXT);
		b.goTo("w1");
		stopHere(b.engine);
		b.pauses.moveTo(
			b.engine.timeline.frames[3]?.position as Position,
			b.now() - 30_000,
		);
		expect(b.pauses.beforePlay(on)).toBe(true);
		expect(b.engine.frame?.text).toBe("w1");
	});

	it("a Sync move with no usable time (0 or negative) does nothing", () => {
		const t = open(TEXT);
		t.goTo("w1");
		stopHere(t.engine);
		t.pauses.moveTo(t.engine.timeline.frames[3]?.position as Position, 0);
		t.wait(90_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
		expect(t.engine.frame?.text).toBe("w4");
	});
});

describe("Play pressed in odd ways", () => {
	const TEXT = `${words(60)} ${words(5)}`;

	it("Play twice before the first has started: only one move", () => {
		const t = open(TEXT);
		t.goTo("w55");
		stopHere(t.engine);
		t.wait(60_000);
		expect(t.pauses.beforePlay(on)).toBe(true);
		const first = t.engine.index;
		expect(t.pauses.beforePlay(on)).toBe(false);
		expect(t.engine.index).toBe(first);
		expect(cursorWord(t.engine)).toBe(15);
	});

	it("a countdown cancelled, a minute passes, then started: still one move", () => {
		const t = open(TEXT);
		t.goTo("w55");
		stopHere(t.engine);
		t.wait(60_000);
		t.pauses.beforePlay(on);
		t.wait(60_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
		expect(cursorWord(t.engine)).toBe(15);
	});

	it("a headset Play while already playing does nothing", () => {
		const t = open(TEXT);
		t.goTo("w55");
		stopHere(t.engine);
		t.wait(60_000);
		t.pauses.beforePlay(on);
		t.engine.play();
		const at = t.engine.index;
		t.wait(120_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
		expect(t.engine.index).toBe(at);
	});

	it("the reader taps a word during the countdown after the move: that choice wins", () => {
		const t = open(TEXT);
		t.goTo("w55");
		stopHere(t.engine);
		t.wait(60_000);
		t.pauses.beforePlay(on); // the move, then the countdown runs
		t.goTo("w58"); // the reader taps a word while the count is on
		t.wait(60_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
		expect(cursorWord(t.engine)).toBe(58);
	});

	it("Play, pause at once, wait 30 s: the pause counts from the last pause", () => {
		const t = open(TEXT);
		t.goTo("w55");
		stopHere(t.engine);
		t.wait(29_000);
		stopHere(t.engine); // a quick play and pause at 29 s restarts the count
		t.wait(29_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
	});

	it("a text read to its end, then Play, starts the text over and moves nothing else", () => {
		const t = open(words(6, 3));
		t.goTo("w5");
		t.engine.play();
		t.clock.advance(120_000);
		expect(t.engine.playing).toBe(false);
		t.wait(120_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
		t.engine.play();
		expect(t.engine.frame?.text).toBe("w1");
	});

	it("a seek while playing, then a pause, then a long wait: back to the new sentence's start", () => {
		const t = open(`${words(30, 10)}`);
		t.goTo("w2");
		t.engine.play();
		t.goTo("w25"); // a jump while playing (a rewind key, a drag along the bar)
		t.engine.pause();
		t.wait(31_000);
		expect(t.pauses.beforePlay(on)).toBe(true);
		expect(cursorWord(t.engine)).toBe(21);
	});

	it("a pause while already paused (two taps on Pause) does not restart the count", () => {
		const t = open(TEXT);
		t.goTo("w55");
		stopHere(t.engine);
		t.wait(31_000);
		t.engine.pause(); // already paused: no event, no reset
		expect(t.pauses.beforePlay(on)).toBe(true);
	});

	it("a move by the reader that is undone to the very same word is still a move", () => {
		const t = open(TEXT);
		t.goTo("w55");
		stopHere(t.engine);
		t.goTo("w50");
		t.goTo("w55"); // "Undo of a jump"
		t.wait(60_000);
		expect(t.pauses.beforePlay(on)).toBe(false);
		expect(cursorWord(t.engine)).toBe(55);
	});
});

describe("Training and the switch", () => {
	it("the switch turned on again after a long pause with it off goes back at once", () => {
		const t = open(words(60));
		t.goTo("w55");
		stopHere(t.engine);
		t.wait(60_000);
		expect(t.pauses.beforePlay({ enabled: false, training: false })).toBe(
			false,
		);
		expect(t.pauses.beforePlay({ enabled: true, training: false })).toBe(true);
	});

	it("a refused attempt in Training keeps the pause time for when Training is over", () => {
		const t = open(words(60));
		t.goTo("w55");
		stopHere(t.engine);
		t.wait(60_000);
		t.pauses.beforePlay({ enabled: true, training: true });
		expect(t.pauses.beforePlay(on)).toBe(true);
	});
});

describe("Stats count no word that was not shown", () => {
	it("the move itself counts nothing, and the words read again are counted once each", () => {
		const document = para(`${words(30, 10)}`);
		const clock = createManualClock();
		const engine = createEngine({
			clock,
			document,
			settings: { wpm: 300 },
		});
		const saved: { wordsRead: number }[] = [];
		const stats = createSessionTracker({
			engine,
			clock,
			now: () => START,
			save: (record: SessionRecord) => {
				saved.push(record);
			},
		});
		let time = START;
		const pauses = trackPauses({ engine, now: () => time, stoppedAt: null });
		const at = (w: string) =>
			engine.timeline.frames.find((f) => f.text.split(" ")[0] === w)
				?.position as Position;
		engine.seek(at("w25"));
		stopHere(engine);
		stats.flush();
		saved.length = 0;
		time += 60_000;
		expect(pauses.beforePlay(on)).toBe(true);
		stats.flush(); // the move alone: nothing shown
		expect(saved).toEqual([]);
		engine.play();
		engine.pause();
		stats.flush();
		// Only the Frame shown at Play counts: w21, one word.
		expect(saved.reduce((sum, r) => sum + r.wordsRead, 0)).toBe(1);
	});
});

// Listen: a fake voice, as in the Listener's own tests.
function fakeSpeaker() {
	const jobs: { job: SpeakJob; handlers: SpeakHandlers }[] = [];
	let active: SpeakHandlers | undefined;
	const speaker: Speaker = {
		speak(job, handlers) {
			jobs.push({ job, handlers });
			active = handlers;
		},
		cancel() {
			active = undefined;
		},
	};
	return {
		speaker,
		jobs,
		get texts() {
			return jobs.map((entry) => entry.job.text);
		},
		start: () => active?.start(),
		boundary: (i: number) => active?.boundary(i),
		end: () => active?.end(),
	};
}

describe("Listen: the voice starts at the new place", () => {
	const TEXT = "One two three. Four five six seven eight. Nine ten.";
	function listen() {
		const document = para(TEXT);
		const clock = createSpeechClock();
		const engine = createEngine({ clock, document, settings: { wpm: 300 } });
		const speech = fakeSpeaker();
		const timers = {
			set: () => 1,
			clear: () => undefined,
		};
		createListener({
			engine,
			document,
			clock,
			speaker: speech.speaker,
			timers,
		});
		let time = START;
		const pauses = trackPauses({ engine, now: () => time, stoppedAt: null });
		return { engine, speech, pauses, wait: (ms: number) => (time += ms) };
	}
	const seek = (engine: Engine, word: string) => {
		const frame = engine.timeline.frames.find((f) => f.text === word);
		engine.seek((frame as { position: Position }).position);
	};

	it("after a long pause mid-sentence, with a voice that reports words, it speaks the sentence from its start", () => {
		const { engine, speech, pauses, wait } = listen();
		seek(engine, "six");
		engine.play();
		speech.start();
		speech.boundary(TEXT.indexOf("seven") - TEXT.indexOf("Four"));
		engine.pause();
		wait(60_000);
		expect(pauses.beforePlay(on)).toBe(true);
		engine.play();
		expect(speech.texts.at(-1)).toBe("Four five six seven eight.");
	});

	it("when the voice was still loading at the pause (never started), it still starts at the sentence", () => {
		const { engine, speech, pauses, wait } = listen();
		seek(engine, "seven");
		engine.play(); // the voice is asked, never says "start"
		engine.pause();
		wait(60_000);
		expect(pauses.beforePlay(on)).toBe(true);
		engine.play();
		expect(speech.texts.at(-1)).toBe("Four five six seven eight.");
	});

	it("a late word boundary after the pause does not count as the reader moving", () => {
		const { engine, speech, pauses, wait } = listen();
		seek(engine, "five");
		engine.play();
		speech.start();
		const late = speech.jobs[0]?.handlers;
		engine.pause();
		// The browser reports a boundary and the end of the cancelled sentence after Pause.
		late?.boundary(0);
		late?.end();
		expect(pauses.moved).toBe(false);
		wait(60_000);
		expect(pauses.beforePlay(on)).toBe(true);
		engine.play();
		expect(speech.texts.at(-1)).toBe("Four five six seven eight.");
	});

	it("after a short pause the voice goes on from the same word", () => {
		const { engine, speech, pauses, wait } = listen();
		seek(engine, "six");
		engine.play();
		speech.start();
		engine.pause();
		wait(29_999);
		expect(pauses.beforePlay(on)).toBe(false);
		engine.play();
		expect(speech.texts.at(-1)).toContain("six");
		expect(speech.texts.at(-1)?.startsWith("Four")).toBe(false);
	});
});
