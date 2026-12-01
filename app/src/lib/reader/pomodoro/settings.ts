import type { NumberRange } from "../range.ts";

export type PomodoroSettings = {
	/** Break up reading into focus rounds with a break after each. */
	pomodoro: boolean;
	/** Show the time to the next break on the reader. Off keeps the breaks. */
	pomodoroShowTimer: boolean;
	/** Reading time between breaks, in minutes. */
	pomodoroFocusMinutes: number;
	pomodoroBreakMinutes: number;
	pomodoroLongBreakMinutes: number;
	/** Focus rounds from one long break to the next. */
	pomodoroRounds: number;
};

/** 1.x's lengths. Off until the reader turns it on. */
export const DEFAULT_POMODORO_SETTINGS: PomodoroSettings = {
	pomodoro: false,
	pomodoroShowTimer: true,
	pomodoroFocusMinutes: 25,
	pomodoroBreakMinutes: 5,
	pomodoroLongBreakMinutes: 20,
	pomodoroRounds: 4,
};

/** 1.x's ranges, in minutes and rounds. */
export const POMODORO_FOCUS_RANGE: NumberRange = {
	min: 5,
	max: 120,
	step: 5,
	decimals: 0,
};
export const POMODORO_BREAK_RANGE: NumberRange = {
	min: 1,
	max: 60,
	step: 1,
	decimals: 0,
};
export const POMODORO_LONG_BREAK_RANGE: NumberRange = {
	min: 5,
	max: 60,
	step: 5,
	decimals: 0,
};
export const POMODORO_ROUNDS_RANGE: NumberRange = {
	min: 2,
	max: 8,
	step: 1,
	decimals: 0,
};

/** The panel's Pomodoro rows. */
export const POMODORO_SETTING_IDS = Object.keys(
	DEFAULT_POMODORO_SETTINGS,
) as (keyof PomodoroSettings)[];
