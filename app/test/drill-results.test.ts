import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
} from "../src/lib/library/store.ts";
import type { DrillResult } from "../src/lib/training/drills/controller.ts";
import { buildTrend, saveDrillResult } from "../src/lib/training/trend.ts";

const sprint: DrillResult = {
	drill: "sprints",
	wpm: 346,
	setWpm: 300,
	sprintWpm: 450,
	comprehension: 80,
	correct: 4,
	questions: 5,
	words: 220,
	ramp: true,
};

const chunk: DrillResult = {
	drill: "chunk-width",
	wpm: 280,
	setWpm: 300,
	chunkWidth: 3,
	comprehension: 60,
	correct: 3,
	questions: 5,
	words: 220,
	ramp: false,
};

let databases = 0;
const store = () => {
	let t = Date.UTC(2026, 10, 1, 12);
	databases += 1;
	return createLibraryStore({
		name: `${LIBRARY_DB_NAME}-drills-${databases}`,
		now: () => {
			t += 86_400_000;
			return t;
		},
	});
};

describe("drill results", () => {
	it("are saved as Training results under the drill's id", async () => {
		const library = store();
		await saveDrillResult(library, sprint);
		await saveDrillResult(library, chunk);

		expect(await library.trainingResults()).toMatchObject([
			{
				kind: "sprints",
				scores: {
					wpm: 346,
					setWpm: 300,
					sprintWpm: 450,
					comprehension: 80,
					correct: 4,
					questions: 5,
					words: 220,
					ramp: 1,
				},
			},
			{
				kind: "chunk-width",
				scores: { wpm: 280, setWpm: 300, chunkWidth: 3, ramp: 0 },
			},
		]);
	});

	it("appear in their own drill's trend and no other", async () => {
		const library = store();
		await saveDrillResult(library, chunk);
		await saveDrillResult(library, sprint);
		await saveDrillResult(library, { ...chunk, wpm: 410, chunkWidth: 4 });
		await library.addTrainingResult({
			kind: "benchmark",
			scores: { wpm: 230, comprehension: 90 },
		});
		const all = await library.trainingResults();

		const trend = buildTrend(all, "chunk-width");

		expect(trend.count).toBe(2);
		expect(trend.points.map((p) => [p.wpm, p.band])).toEqual([
			[280, "read"],
			[410, "skim"],
		]);
		expect(
			trend.rows.map((r) => [r.wpm, r.comprehension, r.chunkWidth]),
		).toEqual([
			[410, 60, 4],
			[280, 60, 3],
		]);
		expect(buildTrend(all, "sprints").count).toBe(1);
		expect(buildTrend(all, "benchmark").count).toBe(1);
	});

	it("leaves a damaged record out and has an empty trend with none", () => {
		expect(buildTrend([], "sprints")).toEqual({
			count: 0,
			points: [],
			rows: [],
		});
		const damaged = {
			id: "x",
			kind: "sprints",
			completedAt: 1,
			scores: { comprehension: 50 },
		};
		expect(buildTrend([damaged], "sprints").count).toBe(0);
	});
});
