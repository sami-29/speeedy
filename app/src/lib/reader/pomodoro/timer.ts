import type { Clock, Engine } from "@speeedy/engine";
import { isRecord, readJson, writeJson } from "../../device-storage.ts";
import type { PomodoroSettings } from "./settings.ts";

/** Where the timer is kept for this tab, so a new text or a refresh does not restart it. */
export const POMODORO_KEY = "speeedy.pomodoro";

const MINUTE_MS = 60_000;
const EXTEND_MS = 5 * MINUTE_MS;
const TICK_MS = 250;

const PHASES = ["focus", "break", "long-break"] as const;
export type PomodoroPhase = (typeof PHASES)[number];

export type PomodoroState = {
	phase: PomodoroPhase;
	/**
	 * Time left in the phase. A focus round counts down only while reading; a break counts
	 * down on its own and stays at 0 until the reader ends it.
	 */
	remainingMs: number;
	/** Focus rounds finished since the timer started. */
	rounds: number;
};

export type PomodoroLengths = Pick<
	PomodoroSettings,
	| "pomodoroFocusMinutes"
	| "pomodoroBreakMinutes"
	| "pomodoroLongBreakMinutes"
	| "pomodoroRounds"
>;

export type PomodoroOptions = {
	engine: Pick<Engine, "on" | "pause" | "playing">;
	/** Wall-clock time: a break runs on it while reading is paused. */
	clock: Clock;
	/** Read each time, so a changed length applies to the round under way. */
	lengths: () => PomodoroLengths;
	storage?: Pick<Storage, "getItem" | "setItem"> | undefined;
	/** The phase, the rounds or the second on show changed. */
	onchange?: (state: PomodoroState) => void;
	/**
	 * A chime is due: `break` or `long-break` as a break starts, and `focus` when its time runs
	 * out, so a reader who looked away hears it, or when it is ended before that.
	 */
	onchime?: (phase: PomodoroPhase) => void;
};

export type Pomodoro = {
	readonly state: PomodoroState;
	/** The reader is back: end the break and start the next focus round. Does not play. */
	endBreak(): void;
	/** Five more minutes of break. */
	extendBreak(): void;
	/** Look at the lengths again. */
	refresh(): void;
	/** Keep the timer and stop listening. */
	dispose(): void;
};

/** Wall-clock time, looked at a few times a second whether or not anything is playing. */
export function createWallClock(): Clock {
	return {
		now: () => Date.now(),
		onTick(listener) {
			const timer = setInterval(listener, TICK_MS);
			return () => clearInterval(timer);
		},
	};
}

type Saved = {
	phase: PomodoroPhase;
	rounds: number;
	/** Reading time of the focus round. */
	doneMs: number;
	/** When the break ends, on the wall clock. */
	endsAt: number;
};

const isCount = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

function savedFrom(value: unknown): Saved | undefined {
	if (!isRecord(value)) return;
	const phase = PHASES.find((entry) => entry === value.phase);
	const { rounds, doneMs, endsAt } = value;
	if (!phase || !isCount(rounds) || !isCount(doneMs) || !isCount(endsAt)) {
		return;
	}
	return { phase, rounds: Math.floor(rounds), doneMs, endsAt };
}

/**
 * Focus rounds with a break after each, and a long break after every few, as in 1.x. A round
 * counts only while the Engine plays. When it runs out the break starts and the Engine
 * pauses; the break then runs on the wall clock, holds reading paused, and lasts until the
 * reader ends it. Because the Engine is paused, no break time is ever part of a Session.
 */
export function createPomodoro({
	engine,
	clock,
	lengths,
	storage,
	onchange,
	onchime,
}: PomodoroOptions): Pomodoro {
	let phase: PomodoroPhase = "focus";
	let rounds = 0;
	/** Reading time of this focus round, before the stretch under way. */
	let doneMs = 0;
	/** When the stretch of reading under way began. */
	let since: number | undefined;
	let endsAt = 0;
	/** The focus chime of this break has sounded. */
	let rung = false;
	let disposed = false;

	const saved = savedFrom(readJson(storage, POMODORO_KEY));
	if (saved) {
		rounds = saved.rounds;
		if (saved.phase === "focus") doneMs = saved.doneMs;
		// A break that ran out while the reader was elsewhere is over: a new round starts.
		else if (saved.endsAt > clock.now()) {
			phase = saved.phase;
			endsAt = saved.endsAt;
		}
	}

	const read = () => doneMs + (since === undefined ? 0 : clock.now() - since);
	const state = (): PomodoroState => ({
		phase,
		remainingMs: Math.max(
			0,
			phase === "focus"
				? lengths().pomodoroFocusMinutes * MINUTE_MS - read()
				: endsAt - clock.now(),
		),
		rounds,
	});
	const onShow = (next: PomodoroState) =>
		`${next.phase} ${next.rounds} ${Math.ceil(next.remainingMs / 1000)}`;

	const save = () => {
		writeJson(storage, POMODORO_KEY, {
			phase,
			rounds,
			doneMs: read(),
			endsAt,
		} satisfies Saved);
	};

	let shown = onShow(state());
	const changed = () => {
		const next = state();
		const key = onShow(next);
		if (key === shown) return;
		shown = key;
		save();
		onchange?.(next);
	};

	const open = () => {
		if (phase === "focus" && since === undefined) since = clock.now();
	};
	const close = () => {
		doneMs = read();
		since = undefined;
	};

	const ringFocus = () => {
		if (rung) return;
		rung = true;
		onchime?.("focus");
	};

	const startBreak = () => {
		close();
		rounds += 1;
		const { pomodoroRounds, pomodoroBreakMinutes, pomodoroLongBreakMinutes } =
			lengths();
		const long = rounds % pomodoroRounds === 0;
		phase = long ? "long-break" : "break";
		const minutes = long ? pomodoroLongBreakMinutes : pomodoroBreakMinutes;
		endsAt = clock.now() + minutes * MINUTE_MS;
		rung = false;
		changed();
		onchime?.(phase);
		engine.pause();
	};

	const tick = () => {
		if (since !== undefined && state().remainingMs === 0) {
			startBreak();
			return;
		}
		changed();
		if (phase !== "focus" && state().remainingMs === 0) ringFocus();
	};

	const stops = [
		engine.on("play", () => {
			if (phase === "focus") {
				open();
				return;
			}
			// A break holds reading, whatever pressed play. Deferred, so every listener hears
			// the play before it hears the pause.
			queueMicrotask(() => {
				if (!disposed && phase !== "focus") engine.pause();
			});
		}),
		engine.on("pause", () => {
			close();
			save();
		}),
		engine.on("end", () => {
			close();
			save();
		}),
		clock.onTick(tick),
	];
	if (engine.playing) open();

	return {
		get state() {
			return state();
		},
		endBreak() {
			if (phase === "focus") return;
			ringFocus();
			phase = "focus";
			doneMs = 0;
			if (engine.playing) open();
			changed();
		},
		extendBreak() {
			if (phase === "focus") return;
			endsAt = Math.max(endsAt, clock.now()) + EXTEND_MS;
			rung = false;
			changed();
		},
		refresh: changed,
		dispose() {
			if (disposed) return;
			disposed = true;
			close();
			save();
			for (const stop of stops) stop();
		},
	};
}

/** Forget the timer: the reader turned it off. */
export function clearPomodoro(
	storage: Pick<Storage, "removeItem"> | undefined,
): void {
	try {
		storage?.removeItem(POMODORO_KEY);
	} catch {
		// Private window or storage blocked.
	}
}

/** "24:59". A started second still counts, so 0:00 means the time is up. */
export function formatTimeLeft(ms: number): string {
	const seconds = Math.ceil(ms / 1000);
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Whole minutes left, for the quiet timer: a started minute still counts. */
export function minutesLeft(ms: number): number {
	return Math.ceil(ms / MINUTE_MS);
}
