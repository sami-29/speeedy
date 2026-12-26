import "fake-indexeddb/auto";
import {
	buildTimeline,
	createEngine,
	createManualClock,
} from "@speeedy/engine";
import { describe, expect, it, vi } from "vitest";
import { library } from "../src/lib/library/instance.ts";
import { handOff, takeHandoff } from "../src/lib/reader/handoff.ts";
import { recordSessions } from "../src/lib/stats/record.ts";
import { trackEvent } from "../src/lib/telemetry.ts";
import { BENCHMARK_PASSAGES } from "../src/lib/training/benchmark/passages.ts";
import { countWords } from "../src/lib/training/benchmark/score.ts";
import { finishLesson } from "../src/lib/training/course/finish.ts";
import { COURSE_PASSAGES } from "../src/lib/training/course/passages.ts";
import { practiceText } from "../src/lib/training/course/practice.ts";
import { courseProgress } from "../src/lib/training/course/progress.ts";
import { DRILL_PASSAGES } from "../src/lib/training/drills/passages.ts";

vi.mock("../src/lib/telemetry.ts", () => ({ trackEvent: vi.fn() }));

describe("Course practice in the reader", () => {
	it("has distinct passages of 600 to 800 words, separate from the tests", () => {
		expect(COURSE_PASSAGES.length).toBeGreaterThanOrEqual(2);
		expect(COURSE_PASSAGES.length).toBeLessThanOrEqual(3);
		const all = [...BENCHMARK_PASSAGES, ...DRILL_PASSAGES, ...COURSE_PASSAGES];
		for (const passage of COURSE_PASSAGES) {
			expect(countWords(passage.text), passage.id).toBeGreaterThanOrEqual(600);
			expect(countWords(passage.text), passage.id).toBeLessThanOrEqual(800);
			expect(
				all.filter((p) => p.id === passage.id || p.title === passage.title),
			).toEqual([passage]);
		}
	});

	it("counts reading without keeping the text or finishing the Lesson on exit", async () => {
		const store = library();
		const passage = COURSE_PASSAGES[0];
		handOff(practiceText(2, passage, "Try this"));
		const entry = takeHandoff();
		if (!entry || !("document" in entry && "practice" in entry))
			throw new Error("No practice");
		expect(takeHandoff()).toBeUndefined();
		expect(entry.practice.prompt).toBe("Try this");
		const clock = createManualClock();
		const engine = createEngine({
			clock,
			timeline: buildTimeline(entry.document, { wpm: 250 }),
		});
		const events: unknown[] = [];
		const recording = recordSessions({
			clock,
			engine,
			store,
			start: { source: entry.source, visit: () => ({ surface: "web" }) },
			track: (name, props) => events.push([name, props]),
			page: {
				window: new EventTarget(),
				document: Object.assign(new EventTarget(), {
					visibilityState: "visible",
				}),
			},
		});
		engine.play();
		clock.advance(1_000);
		engine.pause();
		recording.end();
		await recording.idle();
		expect(await store.sessions()).toMatchObject([
			{ documentId: null, activeMs: 1_000 },
		]);
		expect(events).toEqual([
			[
				"session_started",
				{
					source: "demo",
					surface: "web",
					first_this_month: true,
					days_since_first: "0",
					lifetime_sessions: "1",
				},
			],
		]);
		expect(await store.currentId()).toBeNull();
		expect(courseProgress(await store.trainingResults()).latest.size).toBe(0);
		expect(trackEvent).not.toHaveBeenCalled();
		await finishLesson(entry.practice.lesson);
		expect(trackEvent).toHaveBeenCalledExactlyOnceWith("lesson_finished", {
			lesson: 2,
		});
		expect(
			courseProgress(await store.trainingResults()).latest.get(2)?.scores,
		).toEqual({ lesson: 2 });
		await store.close();
	});
});
