import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
} from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import { followPomodoro } from "../src/lib/reader/pomodoro/follow.ts";
import {
	POMODORO_KEY,
	type PomodoroState,
} from "../src/lib/reader/pomodoro/timer.ts";
import { memoryStorage } from "./fake-audio.ts";

const DOCUMENT: Document = {
	version: 1,
	blocks: [
		{
			kind: "paragraph",
			text: Array.from({ length: 3_000 }, (_, i) => `w${i}`).join(" "),
			spans: [],
		},
	],
};

function setup(on: boolean) {
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(DOCUMENT, { wpm: 300 }),
	});
	const settings = {
		pomodoro: on,
		pomodoroFocusMinutes: 25,
		pomodoroBreakMinutes: 5,
		pomodoroLongBreakMinutes: 20,
		pomodoroRounds: 4,
	};
	const kept = memoryStorage();
	const storage = {
		...kept,
		removeItem: (key: string) => {
			kept.data.delete(key);
		},
	};
	const states: (PomodoroState | undefined)[] = [];
	const follower = followPomodoro({
		engine: () => engine,
		clock: () => clock,
		settings: () => settings,
		storage,
		onchange: (state) => states.push(state),
	});
	return { follower, settings, storage, states, engine, clock };
}

describe("the Pomodoro timer as the settings change", () => {
	it("starts at once when the reader has it on, and not when off", () => {
		expect(setup(true).states.at(-1)).toMatchObject({ phase: "focus" });
		expect(setup(false).states).toEqual([]);
	});

	it("stops and forgets this tab's round when turned off, and starts afresh when on", () => {
		const { follower, settings, storage, states, engine, clock } = setup(true);
		engine.play();
		clock.advance(60_000);
		engine.pause();
		expect(storage.getItem(POMODORO_KEY)).not.toBeNull();

		settings.pomodoro = false;
		follower.follow();
		expect(states.at(-1)).toBeUndefined();
		expect(storage.getItem(POMODORO_KEY)).toBeNull();

		settings.pomodoro = true;
		follower.follow();
		expect(states.at(-1)).toMatchObject({ phase: "focus", rounds: 0 });
	});

	it("keeps the round under way when only a length changes", () => {
		const { follower, settings, states } = setup(true);
		const before = states.length;
		settings.pomodoroFocusMinutes = 30;
		follower.follow();
		expect(states.slice(before).every((each) => each !== undefined)).toBe(true);
	});
});
