import { describe, expect, it } from "vitest";
import {
	buildTimeline,
	createEngine,
	createManualClock,
	createSessionTracker,
	type SessionRecord,
} from "../src/index";
import { paragraphs } from "./helpers";

const SIX = "one two three four five six";

type FakeDocument = EventTarget & { visibilityState: string };

/** 200 ms per Frame at 300 wpm. The wall clock starts at `startEpoch` and follows the Clock. */
function setup({
	text = SIX,
	startEpoch = Date.UTC(2026, 2, 10, 12, 0, 0),
	timeZone,
	onStart,
	heardWhileHidden,
}: {
	text?: string;
	startEpoch?: number;
	timeZone?: string;
	onStart?: (startedAt: number) => void;
	heardWhileHidden?: () => boolean;
} = {}) {
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(paragraphs(text), {
			wpm: 300,
			sentencePauseMultiplier: 0,
			paragraphPauseMultiplier: 1,
		}),
	});
	const saved: SessionRecord[] = [];
	const window = new EventTarget();
	const document = Object.assign(new EventTarget(), {
		visibilityState: "visible",
	}) as FakeDocument;
	const tracker = createSessionTracker({
		engine,
		clock,
		now: () => startEpoch + clock.now(),
		...(timeZone ? { timeZone } : {}),
		page: { window, document },
		save: (record) => saved.push(record),
		...(onStart ? { onStart } : {}),
		...(heardWhileHidden ? { heardWhileHidden } : {}),
	});
	const hide = () => {
		document.visibilityState = "hidden";
		document.dispatchEvent(new Event("visibilitychange"));
	};
	const show = () => {
		document.visibilityState = "visible";
		document.dispatchEvent(new Event("visibilitychange"));
	};
	/** Advance in 10 ms steps, as a real Clock ticks, so no Frame is jumped over. */
	const advance = (ms: number) => {
		for (let left = ms; left > 0; left -= 10) clock.advance(Math.min(10, left));
	};
	return { advance, engine, tracker, saved, window, document, hide, show };
}

describe("Session tracker counts", () => {
	it("active time and the words shown", () => {
		const { engine, advance, tracker, saved } = setup();
		engine.play();
		advance(450);
		engine.pause();
		tracker.flush();
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ activeMs: 450, wordsRead: 3 });
	});

	it("never counts paused time", () => {
		const { engine, advance, tracker, saved } = setup();
		engine.play();
		advance(300);
		engine.pause();
		advance(10_000);
		engine.play();
		advance(100);
		engine.pause();
		tracker.flush();
		expect(saved[0]?.activeMs).toBe(400);
	});

	it("does not count a Frame twice when playback resumes on it", () => {
		const { engine, advance, tracker, saved } = setup();
		engine.play();
		advance(300);
		engine.pause();
		engine.play();
		advance(50);
		engine.pause();
		tracker.flush();
		expect(saved[0]?.wordsRead).toBe(2);
	});

	it("never counts words that were sought over", () => {
		const { engine, advance, tracker, saved } = setup();
		engine.play();
		advance(100);
		engine.seek({ block: 0, offset: 19 });
		advance(50);
		engine.pause();
		tracker.flush();
		// "one" before the jump and "five" after it; two, three and four were skipped.
		expect(engine.frame?.text).toBe("five");
		expect(saved[0]).toMatchObject({ wordsRead: 2, activeMs: 150 });
	});

	it("counts nothing for a seek while paused", () => {
		const { engine, advance, tracker, saved } = setup();
		engine.play();
		advance(100);
		engine.pause();
		engine.seek({ block: 0, offset: 23 });
		tracker.flush();
		expect(saved[0]).toMatchObject({ wordsRead: 1, activeMs: 100 });
	});

	it("counts words read again after going back", () => {
		const { engine, advance, tracker, saved } = setup();
		engine.play();
		advance(450);
		engine.back("paragraph");
		advance(50);
		engine.pause();
		tracker.flush();
		expect(saved[0]?.wordsRead).toBe(4);
	});

	it("saves a finished Session as soon as playback reaches the last word", () => {
		const { engine, advance, tracker, saved } = setup({
			text: "one two three",
		});
		engine.play();
		advance(590);
		expect(saved).toEqual([]);
		advance(10);
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ finished: true, wordsRead: 3 });
		tracker.flush();
		expect(saved).toHaveLength(1);
	});

	it("marks only the Session that reached the last word", () => {
		const { engine, advance, tracker, saved, window } = setup({
			text: "one two three",
		});
		engine.play();
		advance(250);
		window.dispatchEvent(new Event("pagehide"));
		advance(350);
		engine.play();
		advance(250);
		engine.pause();
		tracker.flush();
		expect(saved.map((each) => each.finished)).toEqual([
			undefined,
			true,
			undefined,
		]);
		expect(saved[0]).not.toHaveProperty("finished");
		expect(saved[2]).not.toHaveProperty("finished");
	});

	it("records a replay to the end as a second finished Session of its own", () => {
		// The amendment: a Session that reaches the document's last word records that it
		// finished. Second reading needs two such Sessions, so a replay must be a new one.
		// 200 ms per Frame: three words end 600 ms after play.
		const { engine, advance, tracker, saved } = setup({
			text: "one two three",
		});
		engine.play();
		advance(600);
		engine.play();
		advance(600);
		tracker.flush();
		expect(saved).toHaveLength(2);
		expect(saved).toMatchObject([
			{ finished: true, wordsRead: 3, activeMs: 600 },
			{ finished: true, wordsRead: 3, activeMs: 600 },
		]);
		expect(saved[1]?.startedAt).toBeGreaterThan(saved[0]?.startedAt ?? 0);
	});

	it("leaves a Session that stops one word short unfinished", () => {
		// Frames at 0, 200 and 400 ms; pausing at 390 ms has shown two of three words.
		const { engine, advance, tracker, saved } = setup({
			text: "one two three",
		});
		engine.play();
		advance(390);
		engine.pause();
		tracker.flush();
		expect(saved).toHaveLength(1);
		expect(saved[0]).not.toHaveProperty("finished");
		expect(saved[0]?.wordsRead).toBe(2);
	});

	it("does not carry an end reached while hidden into the next Session", () => {
		const { engine, advance, hide, show, tracker, saved } = setup({
			text: "one two three",
		});
		engine.play();
		advance(250);
		hide();
		advance(1_000);
		show();
		engine.play();
		advance(250);
		engine.pause();
		tracker.flush();
		expect(saved).toHaveLength(2);
		for (const each of saved) expect(each).not.toHaveProperty("finished");
	});

	it("keeps counting up to the end of the Timeline", () => {
		const { engine, advance, tracker, saved } = setup({
			text: "one two three",
		});
		engine.play();
		for (let i = 0; i < 6; i++) advance(100);
		tracker.flush();
		expect(engine.playing).toBe(false);
		expect(saved[0]).toMatchObject({ activeMs: 600, wordsRead: 3 });
	});

	it("saves nothing when nothing was read", () => {
		const { tracker, saved, engine } = setup();
		tracker.flush();
		engine.seek({ block: 0, offset: 10 });
		tracker.flush();
		expect(saved).toEqual([]);
	});

	it("reports the effective words per minute", () => {
		const { engine, advance, tracker, saved } = setup();
		engine.play();
		advance(450);
		engine.pause();
		tracker.flush();
		expect(saved[0]?.wpm).toBe(400);
	});
});

describe("Session dates", () => {
	// 2026-03-01 23:30 UTC is already 2 March in Auckland and still 1 March in Los Angeles.
	const lateInUtc = Date.UTC(2026, 2, 1, 23, 30, 0);

	it("use the reader's local date, not the UTC date", () => {
		for (const [timeZone, date] of [
			["Pacific/Auckland", "2026-03-02"],
			["America/Los_Angeles", "2026-03-01"],
		] as const) {
			const { engine, advance, tracker, saved } = setup({
				startEpoch: lateInUtc,
				timeZone,
			});
			engine.play();
			advance(100);
			engine.pause();
			tracker.flush();
			expect(saved[0]?.date).toBe(date);
		}
	});

	it("count a Session that spans midnight toward its start date", () => {
		// 23:50 on 1 March in Los Angeles (PST).
		const { engine, advance, tracker, saved } = setup({
			text: SIX.repeat(3),
			startEpoch: Date.UTC(2026, 2, 2, 7, 50, 0),
			timeZone: "America/Los_Angeles",
		});
		engine.play();
		advance(1000);
		engine.pause();
		advance(20 * 60_000);
		engine.play();
		advance(500);
		engine.pause();
		tracker.flush();
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({
			date: "2026-03-01",
			activeMs: 1500,
			startedAt: Date.UTC(2026, 2, 2, 7, 50, 0),
		});
	});

	it("start a new Session on the next date after a flush", () => {
		const { engine, advance, tracker, saved } = setup({
			startEpoch: Date.UTC(2026, 2, 2, 7, 50, 0),
			timeZone: "America/Los_Angeles",
		});
		engine.play();
		advance(200);
		engine.pause();
		tracker.flush();
		advance(20 * 60_000);
		engine.play();
		advance(200);
		engine.pause();
		tracker.flush();
		expect(saved.map((s) => s.date)).toEqual(["2026-03-01", "2026-03-02"]);
	});
});

describe("Session tracker flushing", () => {
	it("saves on pagehide and keeps counting afterwards", () => {
		const { engine, advance, window, tracker, saved } = setup();
		engine.play();
		advance(300);
		window.dispatchEvent(new Event("pagehide"));
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ activeMs: 300, wordsRead: 2 });
		advance(200);
		engine.pause();
		tracker.flush();
		expect(saved).toHaveLength(2);
		expect(saved[1]).toMatchObject({ activeMs: 200, wordsRead: 1 });
	});

	it("saves when the page becomes hidden, not when it becomes visible", () => {
		const { engine, advance, hide, show, saved } = setup();
		engine.play();
		advance(300);
		hide();
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ activeMs: 300, wordsRead: 2 });
		show();
		expect(saved).toHaveLength(1);
	});

	it("does not count time or words while the page is hidden", () => {
		const { engine, advance, hide, show, tracker, saved } = setup({
			text: Array.from({ length: 100 }, () => "word").join(" "),
		});
		engine.play();
		advance(300);
		hide();
		advance(5000);
		show();
		advance(100);
		engine.pause();
		tracker.flush();
		expect(saved).toHaveLength(2);
		expect(saved[1]?.activeMs).toBe(100);
	});

	it("stops listening after dispose", () => {
		const { engine, advance, window, tracker, saved } = setup();
		engine.play();
		advance(300);
		tracker.dispose();
		window.dispatchEvent(new Event("pagehide"));
		expect(saved).toEqual([]);
	});
});

describe("Session tracker on a voice heard while the page is hidden", () => {
	const LONG = Array.from({ length: 100 }, () => "word").join(" ");

	it("counts the time and words heard, and records finished at the last word", () => {
		const { engine, advance, hide, saved } = setup({
			text: "one two three",
			heardWhileHidden: () => true,
		});
		engine.play();
		advance(250);
		hide();
		advance(350);
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({
			finished: true,
			wordsRead: 3,
			activeMs: 600,
		});
	});

	it("saves at once when it is paused on a hidden page", () => {
		const { engine, advance, hide, saved } = setup({
			text: LONG,
			heardWhileHidden: () => true,
		});
		engine.play();
		advance(300);
		hide();
		expect(saved).toEqual([]);
		advance(300);
		engine.pause();
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ activeMs: 600, wordsRead: 4 });
	});

	it("counts a Session started from the device's controls while hidden", () => {
		const { engine, advance, hide, saved } = setup({
			text: "one two three",
			heardWhileHidden: () => true,
		});
		engine.play();
		advance(100);
		engine.pause();
		hide();
		expect(saved).toHaveLength(1);
		engine.play();
		advance(600);
		expect(saved).toHaveLength(2);
		expect(saved[1]).toMatchObject({ finished: true });
	});

	it("still saves when the page goes", () => {
		const { engine, advance, hide, window, saved } = setup({
			text: LONG,
			heardWhileHidden: () => true,
		});
		engine.play();
		hide();
		advance(300);
		window.dispatchEvent(new Event("pagehide"));
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ activeMs: 300 });
	});

	it("asks each time, so a switch of mode is followed", () => {
		let heard = true;
		const { engine, advance, hide, show, tracker, saved } = setup({
			text: LONG,
			heardWhileHidden: () => heard,
		});
		engine.play();
		advance(100);
		engine.pause();
		heard = false;
		engine.play();
		advance(200);
		hide();
		advance(5_000);
		show();
		engine.pause();
		tracker.flush();
		expect(saved[0]?.activeMs).toBe(300);
		expect(saved.slice(1).every((each) => each.activeMs < 10)).toBe(true);
	});
});

describe("Session starts", () => {
	it("calls onStart once, when reading first begins, with the start time", () => {
		const starts: number[] = [];
		const { engine, advance, tracker } = setup({
			startEpoch: 5_000,
			onStart: (at) => starts.push(at),
		});
		expect(starts).toEqual([]);
		engine.play();
		advance(300);
		// Pausing and playing again stays inside the Session.
		engine.pause();
		advance(5_000);
		engine.play();
		advance(300);
		engine.pause();
		expect(starts).toEqual([5_000]);
		tracker.flush();
	});

	it("does not call onStart for a play that never reads", () => {
		const starts: number[] = [];
		const { tracker } = setup({ onStart: (at) => starts.push(at) });
		tracker.flush();
		expect(starts).toEqual([]);
	});

	it("starts a new Session after a flush while playing", () => {
		const starts: number[] = [];
		const { engine, advance, tracker, saved } = setup({
			onStart: (at) => starts.push(at),
		});
		engine.play();
		advance(400);
		tracker.flush();
		advance(400);
		engine.pause();
		tracker.flush();
		expect(saved).toHaveLength(2);
		expect(starts).toHaveLength(2);
	});

	it("starts a new Session when the tab comes back to a playing Engine", () => {
		const starts: number[] = [];
		const { engine, advance, hide, show } = setup({
			onStart: (at) => starts.push(at),
		});
		engine.play();
		advance(300);
		hide();
		show();
		advance(300);
		expect(starts).toHaveLength(2);
	});
});
