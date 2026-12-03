import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
} from "@speeedy/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { recordSessions } from "../src/lib/stats/record.ts";
import { onSessionSaved } from "../src/lib/stats/saved.ts";

const START = Date.UTC(2026, 10, 3, 17, 0, 0); // 12:00 in New York on 2026-11-03
const ZONE = "America/New_York";
const WORDS = Array.from({ length: 2_000 }, (_, i) => `word${i}`).join(" ");
const DOCUMENT: Document = {
	version: 1,
	blocks: [{ kind: "paragraph", text: WORDS, spans: [] }],
};

let counter = 0;
let store: LibraryStore;
let tracked: [string, Record<string, unknown>][];

beforeEach(() => {
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-record-${++counter}`,
	});
	tracked = [];
});

afterEach(() => store.close());

/** An Engine on a manual clock at 300 wpm (200 ms a Frame), recording into `into`. */
function setup(
	into: Parameters<typeof recordSessions>[0]["store"] = store,
	document: Document = DOCUMENT,
	onSession?: Parameters<typeof recordSessions>[0]["onSession"],
) {
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(document, {
			wpm: 300,
			sentencePauseMultiplier: 0,
			paragraphPauseMultiplier: 1,
		}),
	});
	const recording = recordSessions({
		engine,
		clock,
		store: into,
		documentId: "doc-1",
		track: (event, props) => tracked.push([event, props]),
		now: () => START + clock.now(),
		timeZone: ZONE,
		...(onSession ? { onSession } : {}),
		page: {
			window: new EventTarget(),
			document: Object.assign(new EventTarget(), {
				visibilityState: "visible",
			}),
		},
	});
	const read = (seconds: number) => {
		engine.play();
		for (let left = seconds * 1000; left > 0; left -= 10) clock.advance(10);
		engine.pause();
	};
	return { engine, clock, recording, read };
}

describe("recording Sessions", () => {
	it("stores the Session the tracker finishes, on the day it began", async () => {
		const { recording, read } = setup();
		read(90);
		recording.end();
		await recording.idle();
		const all = await store.sessions();
		expect(all).toHaveLength(1);
		expect(all[0]).toMatchObject({
			date: "2026-11-03",
			startedAt: START,
			documentId: "doc-1",
			// The Frame at 0 s and the Frame at 90 s are both shown: 451 Frames in 90 s.
			wordsRead: 451,
			wpm: 301,
		});
		expect(all[0]?.activeMs).toBeGreaterThanOrEqual(89_990);
		expect(all[0]?.activeMs).toBeLessThanOrEqual(90_010);
	});

	it("records nothing when nothing was read", async () => {
		const { recording } = setup();
		recording.end();
		await recording.idle();
		expect(await store.sessions()).toEqual([]);
		expect(tracked).toEqual([]);
	});

	it("saves each playback that reaches the end, including two readings of a single word", async () => {
		const singleWord: Document = {
			version: 1,
			blocks: [{ kind: "paragraph", text: "hello", spans: [] }],
		};
		const { engine, clock, recording } = setup(store, singleWord);
		for (let playback = 0; playback < 2; playback++) {
			engine.play();
			clock.advance(200);
		}
		await recording.idle();
		const all = await store.sessions();
		expect(all).toHaveLength(2);
		expect(all[0]?.id).not.toBe(all[1]?.id);
		expect(all).toMatchObject([
			{ documentId: "doc-1", finished: true, wordsRead: 1 },
			{ documentId: "doc-1", finished: true, wordsRead: 1 },
		]);
		recording.end();
		await recording.idle();
		expect(await store.sessions()).toEqual(all);
	});

	it("does not mark a Session finished when it seeks to the last word while paused", async () => {
		const { engine, recording, read } = setup();
		read(1);
		engine.seek({ block: 0, offset: WORDS.length });
		recording.end();
		await recording.idle();
		const all = await store.sessions();
		expect(all).toHaveLength(1);
		expect(all[0]).not.toHaveProperty("finished");
	});

	it("stops recording after end()", async () => {
		const { recording, read } = setup();
		recording.end();
		read(70);
		recording.flush();
		await recording.idle();
		expect(await store.sessions()).toEqual([]);
	});

	it("carries on when the Library will not save, and sends no event", async () => {
		const broken = {
			addSession: () => Promise.reject(new Error("storage blocked")),
			sessions: () => Promise.reject(new Error("storage blocked")),
			dailyGoalChanges: () => Promise.reject(new Error("storage blocked")),
		};
		const { recording, read } = setup(broken);
		read(70);
		expect(() => recording.end()).not.toThrow();
		await expect(recording.idle()).resolves.toBeUndefined();
		expect(tracked).toEqual([]);
	});
});

describe("daily_goal_met", () => {
	const setGoal = (minutes: number) =>
		store.setDailyGoal({ minutes, effectiveDate: "2026-11-03" });

	it("is sent once, when a Session takes the day to the goal, with buckets only", async () => {
		await setGoal(2);
		const { recording, read } = setup();
		read(60);
		recording.flush();
		await recording.idle();
		expect(tracked).toEqual([]);
		read(70);
		recording.flush();
		await recording.idle();
		expect(tracked).toEqual([
			["daily_goal_met", { goal_minutes: "1-5", streak_days: "1" }],
		]);
	});

	it("is not sent again for more reading on a day that already met the goal", async () => {
		await setGoal(1);
		const { recording, read } = setup();
		read(70);
		recording.flush();
		await recording.idle();
		read(70);
		recording.flush();
		await recording.idle();
		expect(tracked).toHaveLength(1);
	});

	it("is not sent while the day is short of the goal", async () => {
		const { recording, read } = setup();
		read(300);
		recording.flush();
		await recording.idle();
		expect(tracked).toEqual([]);
	});

	it("carries the Streak bucket, counting the days before", async () => {
		for (const date of [
			"2026-10-30",
			"2026-10-31",
			"2026-11-01",
			"2026-11-02",
		]) {
			await store.addSession({
				date,
				startedAt: Date.parse(`${date}T15:00:00Z`),
				activeMs: 120_000,
				wordsRead: 500,
				wpm: 250,
				documentId: null,
			});
		}
		await setGoal(1);
		const { recording, read } = setup();
		read(70);
		recording.flush();
		await recording.idle();
		expect(tracked).toEqual([
			["daily_goal_met", { goal_minutes: "1-5", streak_days: "4-7" }],
		]);
	});

	it("uses the goal that applied on the Session's day", async () => {
		await store.setDailyGoal({ minutes: 1, effectiveDate: "2026-11-01" });
		await store.setDailyGoal({ minutes: 30, effectiveDate: "2026-11-04" });
		const { recording, read } = setup();
		read(70);
		recording.flush();
		await recording.idle();
		expect(tracked).toEqual([
			["daily_goal_met", { goal_minutes: "1-5", streak_days: "1" }],
		]);
	});
});

describe("telling the rest of the app", () => {
	it("says a Session was saved once it is in the Library", async () => {
		const counts: Promise<number>[] = [];
		const stop = onSessionSaved(() => {
			counts.push(store.sessions().then((all) => all.length));
		});
		const { recording, read } = setup();
		read(5);
		recording.end();
		await recording.idle();
		stop();
		expect(await Promise.all(counts)).toEqual([1]);
	});
});

describe("telling the reader a Session ended", () => {
	const short: Document = {
		version: 1,
		blocks: [{ kind: "paragraph", text: "one two three", spans: [] }],
	};

	it("hands over the Session as it ends at the last word, then the one stored", async () => {
		const ended: Parameters<
			NonNullable<Parameters<typeof recordSessions>[0]["onSession"]>
		>[0][] = [];
		const { engine, clock, recording } = setup(store, short, (each) =>
			ended.push(each),
		);
		engine.play();
		for (let left = 1_000; left > 0; left -= 10) clock.advance(10);
		// Told at once, before the save has finished.
		expect(ended).toHaveLength(1);
		expect(ended[0]?.record).toMatchObject({ finished: true, wordsRead: 3 });
		const stored = await ended[0]?.saved;
		expect(stored?.id).toBeTruthy();
		expect(await store.sessions()).toEqual([stored]);
		recording.end();
	});

	it("hands over a Session that ends before the last word, not finished", async () => {
		const ended: { finished?: true }[] = [];
		const { recording, read } = setup(store, DOCUMENT, ({ record }) =>
			ended.push(record),
		);
		read(5);
		recording.end();
		await recording.idle();
		expect(ended).toHaveLength(1);
		expect(ended[0]).not.toHaveProperty("finished");
	});

	it("says nothing was stored when the Library will not save", async () => {
		const broken = {
			addSession: () => Promise.reject(new Error("storage blocked")),
			sessions: () => Promise.reject(new Error("storage blocked")),
			dailyGoalChanges: () => Promise.reject(new Error("storage blocked")),
		};
		const saved: Promise<unknown>[] = [];
		const { recording, read } = setup(broken, DOCUMENT, (each) =>
			saved.push(each.saved),
		);
		read(5);
		recording.end();
		expect(saved).toHaveLength(1);
		await expect(saved[0]).resolves.toBeUndefined();
	});
});
