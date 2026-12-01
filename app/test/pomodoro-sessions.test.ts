import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
	daySummary,
} from "@speeedy/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { createPomodoro } from "../src/lib/reader/pomodoro/timer.ts";
import { recordSessions } from "../src/lib/stats/record.ts";

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 1, 17, 0, 0); // 12:00 in New York on 2026-12-01
const ZONE = "America/New_York";
const DOCUMENT: Document = {
	version: 1,
	blocks: [
		{
			kind: "paragraph",
			text: Array.from({ length: 6_000 }, (_, i) => `w${i}`).join(" "),
			spans: [],
		},
	],
};

let counter = 0;
let store: LibraryStore;
let tracked: string[];

beforeEach(() => {
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-pomodoro-${++counter}`,
	});
	tracked = [];
});

afterEach(() => store.close());

/** The reader as it is wired: one Engine that records Sessions and runs a Pomodoro. */
function setup() {
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(DOCUMENT, { wpm: 300 }),
	});
	const recording = recordSessions({
		engine,
		clock,
		store,
		track: (event) => tracked.push(event),
		now: () => START + clock.now(),
		timeZone: ZONE,
		page: {
			window: new EventTarget(),
			document: Object.assign(new EventTarget(), {
				visibilityState: "visible",
			}),
		},
	});
	const pomodoro = createPomodoro({
		engine,
		clock,
		lengths: () => ({
			pomodoroFocusMinutes: 5,
			pomodoroBreakMinutes: 5,
			pomodoroLongBreakMinutes: 20,
			pomodoroRounds: 4,
		}),
	});
	const pass = (ms: number) => {
		for (let left = ms; left > 0; left -= 100) clock.advance(100);
	};
	return { engine, recording, pomodoro, pass };
}

describe("break time and reading time", () => {
	it("leaves the break out of the Session and out of the Daily Goal", async () => {
		// A goal the reading alone misses (6 of 8 minutes) and reading plus break would meet.
		await store.setDailyGoal({ minutes: 8, effectiveDate: "2026-12-01" });
		const { engine, recording, pomodoro, pass } = setup();

		engine.play();
		pass(5 * MINUTE); // the focus round: the break starts and pauses reading
		expect(pomodoro.state.phase).toBe("break");
		pass(7 * MINUTE); // the whole break, and two minutes before the reader is back
		pomodoro.endBreak();
		engine.play();
		pass(MINUTE);
		engine.pause();
		recording.end();
		await recording.idle();

		const sessions = await store.sessions();
		expect(sessions).toHaveLength(1);
		expect(sessions[0]?.activeMs).toBe(6 * MINUTE);
		const day = daySummary(
			sessions,
			await store.dailyGoalChanges(),
			"2026-12-01",
		);
		expect(day.activeMs).toBe(6 * MINUTE);
		expect(day.goalMet).toBe(false);
		expect(tracked).toEqual([]);
	});

	it("records nothing for a break on its own", async () => {
		const { engine, recording, pass } = setup();
		engine.play();
		pass(5 * MINUTE);
		recording.flush(); // the page is hidden as the break starts
		pass(10 * MINUTE);
		recording.end();
		await recording.idle();
		const sessions = await store.sessions();
		expect(sessions.map((session) => session.activeMs)).toEqual([5 * MINUTE]);
	});
});
