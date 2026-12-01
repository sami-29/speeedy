import { describe, expect, it } from "vitest";
import { trainingDrills } from "../src/lib/training/registry.ts";

describe("the Training drills registry", () => {
	it("holds the Benchmark, speed sprints and chunk-width practice", () => {
		expect(trainingDrills.drills().map((drill) => drill.id)).toEqual([
			"benchmark",
			"sprints",
			"chunk-width",
		]);
	});

	it("declares each drill's Clock, pacing rules, settings and analytics value", () => {
		expect(trainingDrills.get("sprints")).toMatchObject({
			kind: "drill",
			analyticsValue: "sprints",
			clock: "timer",
			pacingRules: ["base-wpm", "punctuation-pauses", "ramp", "sprints"],
			settingsUsed: ["wpm", "ramp"],
		});
		expect(trainingDrills.get("chunk-width")).toMatchObject({
			kind: "drill",
			analyticsValue: "chunk_width",
			clock: "timer",
			pacingRules: ["base-wpm", "punctuation-pauses", "ramp"],
			settingsUsed: ["wpm", "chunkWidth", "ramp"],
		});
	});
});
