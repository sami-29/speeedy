import { createRegistry } from "@speeedy/contracts";
import type { Component } from "svelte";

/** A Training drill's view is loaded on demand, like a Reading Mode's. */
export type DrillView = () => Promise<{ default: Component }>;

/** The Training drills: the Benchmark, speed sprints and chunk-width practice. */
export const trainingDrills = createRegistry<DrillView>();

trainingDrills.register({
	kind: "drill",
	id: "benchmark",
	analyticsValue: "benchmark",
	view: () => import("./BenchmarkTest.svelte"),
	// The reader sets the pace by pressing Done, so no pacing rule applies.
	pacingRules: [],
	clock: "timer",
	settingsUsed: [],
});

trainingDrills.register({
	kind: "drill",
	id: "sprints",
	analyticsValue: "sprints",
	view: () => import("./drills/SprintsDrill.svelte"),
	pacingRules: ["base-wpm", "punctuation-pauses", "ramp", "sprints"],
	clock: "timer",
	settingsUsed: ["wpm", "ramp"],
});

trainingDrills.register({
	kind: "drill",
	id: "chunk-width",
	analyticsValue: "chunk_width",
	view: () => import("./drills/ChunkWidthDrill.svelte"),
	pacingRules: ["base-wpm", "punctuation-pauses", "ramp"],
	clock: "timer",
	settingsUsed: ["wpm", "chunkWidth", "ramp"],
});
