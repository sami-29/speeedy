import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
	type ManualClock,
} from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_POMODORO_SETTINGS,
	POMODORO_BREAK_RANGE,
	POMODORO_FOCUS_RANGE,
	POMODORO_LONG_BREAK_RANGE,
	POMODORO_ROUNDS_RANGE,
} from "../src/lib/reader/pomodoro/settings.ts";
import {
	clearPomodoro,
	createPomodoro,
	formatTimeLeft,
	minutesLeft,
	POMODORO_KEY,
	type PomodoroLengths,
	type PomodoroState,
} from "../src/lib/reader/pomodoro/timer.ts";
import { memoryStorage } from "./fake-audio.ts";

const MINUTE = 60_000;
// Long enough that no test reads to the end: 100 minutes at 300 WPM.
const DOCUMENT: Document = {
	version: 1,
	blocks: [
		{
			kind: "paragraph",
			text: Array.from({ length: 30_000 }, (_, i) => `w${i}`).join(" "),
			spans: [],
		},
	],
};
const TIMELINE = () => buildTimeline(DOCUMENT, { wpm: 300 });

const LENGTHS: PomodoroLengths = {
	pomodoroFocusMinutes: 25,
	pomodoroBreakMinutes: 5,
	pomodoroLongBreakMinutes: 20,
	pomodoroRounds: 4,
};

/** Move time on in the steps a ticking wall clock would take. */
function pass(clock: ManualClock, ms: number) {
	for (let left = ms; left > 0; left -= 250) {
		clock.advance(Math.min(left, 250));
	}
}

function setup({
	lengths = {},
	storage = memoryStorage(),
	clock = createManualClock(),
}: {
	lengths?: Partial<PomodoroLengths>;
	storage?: ReturnType<typeof memoryStorage>;
	clock?: ManualClock;
} = {}) {
	const engine = createEngine({ clock, timeline: TIMELINE() });
	const current = { ...LENGTHS, ...lengths };
	const states: PomodoroState[] = [];
	const chimes: string[] = [];
	const pomodoro = createPomodoro({
		engine,
		clock,
		lengths: () => current,
		storage,
		onchange: (state) => states.push(state),
		onchime: (chime) => chimes.push(chime),
	});
	/** Play for `ms`, then pause if the break has not already. */
	const read = (ms: number) => {
		engine.play();
		pass(clock, ms);
		engine.pause();
	};
	return { engine, clock, pomodoro, current, states, chimes, storage, read };
}

describe("the Pomodoro settings", () => {
	it("start with 1.x's lengths, off, and with the timer on show", () => {
		expect(DEFAULT_POMODORO_SETTINGS).toEqual({
			pomodoro: false,
			pomodoroShowTimer: true,
			pomodoroFocusMinutes: 25,
			pomodoroBreakMinutes: 5,
			pomodoroLongBreakMinutes: 20,
			pomodoroRounds: 4,
		});
	});

	it("take 1.x's ranges", () => {
		expect(POMODORO_FOCUS_RANGE).toMatchObject({ min: 5, max: 120 });
		expect(POMODORO_BREAK_RANGE).toMatchObject({ min: 1, max: 60 });
		expect(POMODORO_LONG_BREAK_RANGE).toMatchObject({ min: 5, max: 60 });
		expect(POMODORO_ROUNDS_RANGE).toMatchObject({ min: 2, max: 8 });
	});
});

describe("a focus round", () => {
	it("counts down only while reading", () => {
		const { pomodoro, clock, read } = setup();
		expect(pomodoro.state).toEqual({
			phase: "focus",
			remainingMs: 25 * MINUTE,
			rounds: 0,
		});
		read(10 * MINUTE);
		pass(clock, 3 * MINUTE);
		expect(pomodoro.state.remainingMs).toBe(15 * MINUTE);
		read(MINUTE);
		expect(pomodoro.state.remainingMs).toBe(14 * MINUTE);
	});

	it("counts from the start when reading is already under way", () => {
		const clock = createManualClock();
		const engine = createEngine({ clock, timeline: TIMELINE() });
		engine.play();
		const pomodoro = createPomodoro({ engine, clock, lengths: () => LENGTHS });
		pass(clock, MINUTE);
		expect(pomodoro.state.remainingMs).toBe(24 * MINUTE);
	});

	it("tells its owner when the second on show changes, not on every tick", () => {
		const { states, read } = setup();
		const before = states.length;
		read(3_000);
		const seconds = states
			.slice(before)
			.map((state) => formatTimeLeft(state.remainingMs));
		expect(seconds).toEqual(["24:59", "24:58", "24:57"]);
	});

	it("takes a changed length at once", () => {
		const { pomodoro, current, read } = setup();
		read(10 * MINUTE);
		current.pomodoroFocusMinutes = 30;
		pomodoro.refresh();
		expect(pomodoro.state.remainingMs).toBe(20 * MINUTE);
	});
});

describe("a break", () => {
	it("starts when the focus time runs out, and pauses reading", () => {
		const { engine, pomodoro, clock } = setup();
		engine.play();
		pass(clock, 25 * MINUTE);
		expect(pomodoro.state).toEqual({
			phase: "break",
			remainingMs: 5 * MINUTE,
			rounds: 1,
		});
		expect(engine.playing).toBe(false);
	});

	it("counts down while reading is paused", () => {
		const { pomodoro, clock, read } = setup();
		read(25 * MINUTE);
		pass(clock, 2 * MINUTE);
		expect(pomodoro.state).toMatchObject({
			phase: "break",
			remainingMs: 3 * MINUTE,
		});
	});

	it("stays when it runs out: reading never starts on its own", () => {
		const { engine, pomodoro, clock, read } = setup();
		read(25 * MINUTE);
		const position = engine.position;
		pass(clock, 12 * MINUTE);
		expect(pomodoro.state).toMatchObject({ phase: "break", remainingMs: 0 });
		expect(engine.playing).toBe(false);
		expect(engine.position).toEqual(position);
	});

	it("ends when the reader is back, without starting to read", () => {
		const { engine, pomodoro, read } = setup();
		read(25 * MINUTE);
		pomodoro.endBreak();
		expect(pomodoro.state).toEqual({
			phase: "focus",
			remainingMs: 25 * MINUTE,
			rounds: 1,
		});
		expect(engine.playing).toBe(false);
	});

	it("keeps reading paused if something presses play during it", async () => {
		const { engine, pomodoro, read } = setup();
		read(25 * MINUTE);
		engine.play();
		await Promise.resolve();
		expect(engine.playing).toBe(false);
		expect(pomodoro.state.phase).toBe("break");
	});

	it("is the long one after every fourth round, or as many as the reader set", () => {
		const { pomodoro, read } = setup({ lengths: { pomodoroRounds: 2 } });
		const phases: string[] = [];
		for (let round = 0; round < 4; round += 1) {
			read(25 * MINUTE);
			phases.push(pomodoro.state.phase);
			if (pomodoro.state.phase === "long-break") {
				expect(pomodoro.state.remainingMs).toBe(20 * MINUTE);
			}
			pomodoro.endBreak();
		}
		expect(phases).toEqual(["break", "long-break", "break", "long-break"]);
	});

	it("can be five minutes longer, also once it has run out", () => {
		const { pomodoro, clock, read } = setup();
		read(25 * MINUTE);
		pomodoro.extendBreak();
		expect(pomodoro.state.remainingMs).toBe(10 * MINUTE);
		pass(clock, 17 * MINUTE);
		expect(pomodoro.state.remainingMs).toBe(0);
		pomodoro.extendBreak();
		expect(pomodoro.state.remainingMs).toBe(5 * MINUTE);
	});
});

describe("the chimes", () => {
	it("say nothing when the timer starts or while a round counts down", () => {
		const { chimes, read } = setup();
		read(10 * MINUTE);
		expect(chimes).toEqual([]);
	});

	it("ring the break as it starts, and the long one after every fourth round", () => {
		const { pomodoro, chimes, read } = setup({
			lengths: { pomodoroRounds: 2 },
		});
		read(25 * MINUTE);
		expect(chimes).toEqual(["break"]);
		pomodoro.endBreak();
		read(25 * MINUTE);
		expect(chimes).toEqual(["break", "focus", "long-break"]);
	});

	it("ring focus when the break runs out, once, and not again when it is ended", () => {
		const { pomodoro, chimes, clock, read } = setup();
		read(25 * MINUTE);
		pass(clock, 5 * MINUTE);
		expect(chimes).toEqual(["break", "focus"]);
		pass(clock, MINUTE);
		pomodoro.endBreak();
		expect(chimes).toEqual(["break", "focus"]);
	});

	it("ring focus when the reader cuts the break short", () => {
		const { pomodoro, chimes, read } = setup();
		read(25 * MINUTE);
		pomodoro.endBreak();
		expect(chimes).toEqual(["break", "focus"]);
		pomodoro.endBreak();
		expect(chimes).toEqual(["break", "focus"]);
	});

	it("ring focus again after five more minutes run out", () => {
		const { pomodoro, chimes, clock, read } = setup();
		read(25 * MINUTE);
		pass(clock, 5 * MINUTE);
		pomodoro.extendBreak();
		pass(clock, 5 * MINUTE);
		expect(chimes).toEqual(["break", "focus", "focus"]);
	});

	it("ring focus for a break that was under way across a refresh", () => {
		const first = setup();
		first.read(25 * MINUTE);
		first.pomodoro.dispose();
		const second = setup({ storage: first.storage, clock: first.clock });
		pass(first.clock, 5 * MINUTE);
		expect(second.chimes).toEqual(["focus"]);
	});
});

describe("across a new text or a refresh", () => {
	it("keeps the time read and the rounds", () => {
		const first = setup();
		first.read(25 * MINUTE);
		first.pomodoro.endBreak();
		first.read(7 * MINUTE);
		first.pomodoro.dispose();
		const second = setup({ storage: first.storage, clock: first.clock });
		expect(second.pomodoro.state).toEqual({
			phase: "focus",
			remainingMs: 18 * MINUTE,
			rounds: 1,
		});
	});

	it("keeps a break that is still running", () => {
		const first = setup();
		first.read(25 * MINUTE);
		first.pomodoro.dispose();
		pass(first.clock, 2 * MINUTE);
		const second = setup({ storage: first.storage, clock: first.clock });
		expect(second.pomodoro.state).toEqual({
			phase: "break",
			remainingMs: 3 * MINUTE,
			rounds: 1,
		});
	});

	it("starts a fresh round when the break ran out while the reader was away", () => {
		const first = setup();
		first.read(25 * MINUTE);
		first.pomodoro.dispose();
		pass(first.clock, 30 * MINUTE);
		const second = setup({ storage: first.storage, clock: first.clock });
		expect(second.pomodoro.state).toEqual({
			phase: "focus",
			remainingMs: 25 * MINUTE,
			rounds: 1,
		});
	});

	it("starts fresh from a damaged or forgotten timer", () => {
		const fresh = { phase: "focus", remainingMs: 25 * MINUTE, rounds: 0 };
		for (const saved of [
			"not json",
			"null",
			JSON.stringify({ phase: "nap", rounds: 1, doneMs: 5, endsAt: 0 }),
			JSON.stringify({ phase: "focus", rounds: -1, doneMs: "5", endsAt: 0 }),
		]) {
			const { pomodoro } = setup({
				storage: memoryStorage({ [POMODORO_KEY]: saved }),
			});
			expect(pomodoro.state, saved).toEqual(fresh);
		}
	});

	it("is forgotten when the reader turns it off", () => {
		const storage = memoryStorage();
		const remover = {
			removeItem: (key: string) => {
				storage.data.delete(key);
			},
		};
		const first = setup({ storage });
		first.read(10 * MINUTE);
		first.pomodoro.dispose();
		clearPomodoro(remover);
		expect(setup({ storage }).pomodoro.state.remainingMs).toBe(25 * MINUTE);
	});

	it("stops counting and pausing once disposed", () => {
		const { engine, clock, pomodoro } = setup();
		pomodoro.dispose();
		engine.play();
		pass(clock, 30 * MINUTE);
		expect(engine.playing).toBe(true);
		expect(clock.listeners).toBe(1); // the Engine's own
	});
});

describe("the time on show", () => {
	it("is minutes and seconds, counting a started second", () => {
		expect(formatTimeLeft(25 * MINUTE)).toBe("25:00");
		expect(formatTimeLeft(25 * MINUTE - 1)).toBe("25:00");
		expect(formatTimeLeft(61_000)).toBe("1:01");
		expect(formatTimeLeft(1)).toBe("0:01");
		expect(formatTimeLeft(0)).toBe("0:00");
		expect(formatTimeLeft(120 * MINUTE)).toBe("120:00");
	});

	it("is whole minutes for the quiet timer, counting a started minute", () => {
		expect(minutesLeft(25 * MINUTE)).toBe(25);
		expect(minutesLeft(24 * MINUTE + 1)).toBe(25);
		expect(minutesLeft(1)).toBe(1);
		expect(minutesLeft(0)).toBe(0);
	});
});
