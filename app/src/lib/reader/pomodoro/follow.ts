import type { Clock } from "@speeedy/engine";
import {
	clearPomodoro,
	createPomodoro,
	type Pomodoro,
	type PomodoroLengths,
	type PomodoroOptions,
	type PomodoroState,
} from "./timer.ts";

export type PomodoroFollowOptions = Pick<PomodoroOptions, "onchime"> & {
	/** The Engine a timer started now follows. */
	engine: () => PomodoroOptions["engine"];
	/** A fresh wall clock for each timer started. */
	clock: () => Clock;
	/** The reader's settings, read each time: whether the timer is on, and its lengths. */
	settings: () => PomodoroLengths & { pomodoro: boolean };
	storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
	/** The timer's state changed, or undefined once it is off. */
	onchange: (state: PomodoroState | undefined) => void;
};

export type PomodoroFollower = {
	/** Start, stop or update the timer after a change of settings. */
	follow(): void;
	endBreak(): void;
	extendBreak(): void;
	/** Keep the timer for this tab and stop listening. */
	dispose(): void;
};

/**
 * The Pomodoro timer while the reader has it on. It starts at once if it is on, so a break in
 * progress holds the text from the start. Turned off, it forgets this tab's round.
 */
export function followPomodoro({
	engine,
	clock,
	settings,
	storage,
	onchime,
	onchange,
}: PomodoroFollowOptions): PomodoroFollower {
	let pomodoro: Pomodoro | undefined;
	const follow = () => {
		const on = settings().pomodoro;
		if (on && !pomodoro) {
			pomodoro = createPomodoro({
				engine: engine(),
				clock: clock(),
				lengths: settings,
				storage,
				onchime,
				onchange,
			});
			onchange(pomodoro.state);
		} else if (!on && pomodoro) {
			pomodoro.dispose();
			pomodoro = undefined;
			onchange(undefined);
			clearPomodoro(storage);
		} else pomodoro?.refresh();
	};
	follow();
	return {
		follow,
		endBreak: () => pomodoro?.endBreak(),
		extendBreak: () => pomodoro?.extendBreak(),
		dispose: () => pomodoro?.dispose(),
	};
}
