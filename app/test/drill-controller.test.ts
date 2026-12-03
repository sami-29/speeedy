import type { Engine } from "@speeedy/engine";
import { createManualClock } from "@speeedy/engine";
import { describe, expect, it, vi } from "vitest";
import type { TrainingResult } from "../src/lib/library/store.ts";
import { buildAchievements } from "../src/lib/stats/achievements.ts";
import { createDrill } from "../src/lib/training/drills/controller.ts";
import type { DrillKind } from "../src/lib/training/drills/pacing.ts";
import type { Passage } from "../src/lib/training/drills/passages.ts";
import { DEFAULT_TRAINING_SETTINGS } from "../src/lib/training/drills/settings.ts";
import { saveDrillResult } from "../src/lib/training/trend.ts";

/** Plain four-letter words: no punctuation, so no pause changes a Frame's time. */
const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");

const question = (n: number) => ({
	q: `Question ${n}?`,
	options: [`a${n}`, `b${n}`, `c${n}`, `d${n}`],
	correct: n % 4,
});

const passage = (id: string, count = 200): Passage => ({
	id,
	title: `Passage ${id}`,
	text: words(count),
	questions: [question(0), question(1), question(2), question(3)],
});

const setup = (drill: DrillKind) => {
	const clock = createManualClock();
	const onChange = vi.fn();
	const run = createDrill({
		drill,
		passages: [passage("A"), passage("B")],
		clock,
		random: () => 0,
		onChange,
	});
	return { clock, run, onChange };
};

/** The Engine of the open run. */
const engineOf = (run: ReturnType<typeof setup>["run"]): Engine => {
	const open = run.run();
	if (!open) throw new Error("no run is open");
	return open.engine;
};

/** Plays the open run to its end on the manual Clock, as the view does. */
const playThrough = (
	clock: ReturnType<typeof createManualClock>,
	engine: Engine,
) => {
	engine.play();
	clock.advance(engine.timeline.totalMs + 1);
};

const answerAll = (run: ReturnType<typeof setup>["run"]) => {
	run.state().questions.forEach((asked, i) => {
		run.answer(i, asked.correct);
	});
};

const settings = { ...DEFAULT_TRAINING_SETTINGS, wpm: 300 };

describe("a speed sprint", () => {
	it("starts on a passage with an Engine, and shows no questions yet", () => {
		const { run } = setup("sprints");
		expect(run.state().phase).toBe("intro");
		expect(run.run()).toBeNull();

		run.start(settings);

		expect(run.state().phase).toBe("playing");
		expect(run.state().passage).toEqual({
			id: "A",
			title: "Passage A",
			words: 200,
		});
		expect(run.state().questions).toEqual([]);
		expect(engineOf(run).frame?.text).toBe("word");
		expect(run.run()?.doc.blocks).toHaveLength(1);
	});

	it("reads the last 20 words of every 50 at one and a half times the speed", () => {
		const { run } = setup("sprints");
		run.start(settings);
		const shown = engineOf(run).timeline.frames;
		// 300 WPM is 200 ms a word; a sprint word takes 200 / 1.5.
		expect(shown[0]?.durationMs).toBeCloseTo(200, 2);
		expect(shown[29]?.durationMs).toBeCloseTo(200, 2);
		expect(shown[30]?.durationMs).toBeCloseTo(133.333, 2);
		expect(shown[49]?.durationMs).toBeCloseTo(133.333, 2);
		expect(shown[50]?.durationMs).toBeCloseTo(200, 2);
	});

	it("asks the questions when the Engine reaches the end, not before", () => {
		const { clock, run, onChange } = setup("sprints");
		run.start(settings);
		const engine = engineOf(run);
		engine.play();
		clock.advance(engine.timeline.totalMs / 2);
		expect(run.state().phase).toBe("playing");
		expect(onChange).not.toHaveBeenCalled();

		clock.advance(engine.timeline.totalMs);

		expect(run.state().phase).toBe("quiz");
		expect(run.state().questions).toHaveLength(4);
		expect(run.state().answers).toEqual([null, null, null, null]);
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(run.run()).toBeNull();
	});

	it("scores the answers and reports the speed the Timeline played at", () => {
		const { clock, run } = setup("sprints");
		run.start(settings);
		playThrough(clock, engineOf(run));
		expect(run.submit()).toBeUndefined();
		for (const [i, asked] of run.state().questions.entries()) {
			const right = asked.correct;
			run.answer(i, i < 3 ? right : (right + 1) % 4);
		}

		const result = run.submit();

		// 4 periods of 50: 30 words at 200 ms and 20 at 133.33 ms make 34 666.7 ms in all.
		expect(result).toEqual({
			drill: "sprints",
			wpm: 346,
			setWpm: 300,
			sprintWpm: 450,
			comprehension: 75,
			correct: 3,
			questions: 4,
			words: 200,
			ramp: false,
		});
		expect(run.state().phase).toBe("results");
		expect(run.state().result).toEqual(result);
	});
});

describe("a chunk-width drill", () => {
	it("shows the chosen number of words per Frame", () => {
		const { run } = setup("chunk-width");
		run.start({ ...settings, chunkWidth: 4 });
		const shown = engineOf(run).timeline.frames;
		expect(shown).toHaveLength(50);
		expect(shown[0]?.text).toBe("word word word word");
		expect(shown[0]?.durationMs).toBeCloseTo(800, 2);
	});

	it("saves the width it was read at, and no sprint speed", () => {
		const { clock, run } = setup("chunk-width");
		run.start({ ...settings, chunkWidth: 3 });
		playThrough(clock, engineOf(run));
		answerAll(run);

		expect(run.submit()).toEqual({
			drill: "chunk-width",
			wpm: 300,
			setWpm: 300,
			chunkWidth: 3,
			comprehension: 100,
			correct: 4,
			questions: 4,
			words: 200,
			ramp: false,
		});
	});
});

describe("the ramp", () => {
	it("is off unless the setting is on", () => {
		const { run } = setup("chunk-width");
		run.start({ ...settings, chunkWidth: 2 });
		expect(engineOf(run).timeline.frames[0]?.durationMs).toBeCloseTo(400, 2);
	});

	it("starts at 70% of the speed and is at full speed after 60 words", () => {
		const { clock, run } = setup("chunk-width");
		run.start({ ...settings, chunkWidth: 2, ramp: true });
		const engine = engineOf(run);
		const shown = engine.timeline.frames;
		expect(shown[0]?.durationMs).toBeCloseTo(400 / 0.7, 2);
		expect(shown[15]?.durationMs).toBeCloseTo(400 / 0.85, 2);
		expect(shown[30]?.durationMs).toBeCloseTo(400, 2);
		playThrough(clock, engine);
		answerAll(run);
		const result = run.submit();
		expect(result?.ramp).toBe(true);
		expect(result?.wpm).toBeLessThan(300);
	});
});

describe("a run left or repeated", () => {
	it("stops without a result, with the Engine paused", () => {
		const { clock, run } = setup("sprints");
		run.start(settings);
		const engine = engineOf(run);
		engine.play();

		run.stop();

		expect(engine.playing).toBe(false);
		expect(run.state()).toMatchObject({ phase: "intro", result: null });
		expect(run.run()).toBeNull();
		clock.advance(10 ** 7);
		expect(run.state().phase).toBe("intro");
	});

	it("picks another passage the next time", () => {
		const { run } = setup("sprints");
		run.start(settings);
		expect(run.state().passage?.id).toBe("A");
		run.stop();
		run.start(settings);
		expect(run.state().passage?.id).toBe("B");
	});

	it("goes back to the intro from the results", () => {
		const { clock, run } = setup("sprints");
		run.start(settings);
		playThrough(clock, engineOf(run));
		answerAll(run);
		run.submit();

		run.again();

		expect(run.state()).toMatchObject({
			phase: "intro",
			passage: null,
			questions: [],
			result: null,
		});
	});
});

// Ten drills counts every non-Benchmark Training result, so a result must be written only
// when a drill is finished. PacedDrill.svelte saves in its submit(), and only what the
// drill's own submit() returns; this runs the same steps against a store that keeps them.
describe("what Ten drills counts", () => {
	const keeping = () => {
		const results: TrainingResult[] = [];
		return {
			results,
			async addTrainingResult(result: {
				kind: string;
				scores: Record<string, number>;
			}) {
				const stored = { id: `r${results.length}`, completedAt: 1, ...result };
				results.push(stored);
				return stored;
			},
		};
	};
	const submitAndSave = async (
		run: ReturnType<typeof setup>["run"],
		store: ReturnType<typeof keeping>,
	) => {
		const result = run.submit();
		if (result) await saveDrillResult(store, result);
	};
	const drillsCounted = (results: TrainingResult[]) =>
		buildAchievements({
			sessions: [],
			trainingResults: results,
			documents: [],
			goalChanges: [],
			timeZone: "UTC",
		}).find((each) => each.id === "ten-drills")?.sofar?.have;

	it("writes nothing for a drill left, stopped part way or never answered", async () => {
		const store = keeping();
		for (const drill of ["sprints", "chunk-width"] as const) {
			// Left while the words play.
			const left = setup(drill);
			left.run.start(settings);
			const engine = engineOf(left.run);
			engine.play();
			left.clock.advance(engine.timeline.totalMs / 2);
			await submitAndSave(left.run, store);
			left.run.stop();
			await submitAndSave(left.run, store);

			// Read to the end, but the questions not all answered.
			const unanswered = setup(drill);
			unanswered.run.start(settings);
			playThrough(unanswered.clock, engineOf(unanswered.run));
			unanswered.run.answer(0, 0);
			await submitAndSave(unanswered.run, store);
		}
		expect(store.results).toEqual([]);
		expect(drillsCounted(store.results)).toBe(0);
	});

	it("writes one result, and counts one drill, for a drill finished", async () => {
		const store = keeping();
		const { clock, run } = setup("sprints");
		run.start(settings);
		playThrough(clock, engineOf(run));
		answerAll(run);
		await submitAndSave(run, store);
		// Submitting again does not count it twice.
		await submitAndSave(run, store);
		expect(store.results).toHaveLength(1);
		expect(drillsCounted(store.results)).toBe(1);
	});
});
