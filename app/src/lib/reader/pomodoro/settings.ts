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
