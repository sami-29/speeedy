import { describe, expect, it } from "vitest";
import { BENCHMARK_PASSAGES } from "../src/lib/training/benchmark/passages.ts";
import { countWords } from "../src/lib/training/benchmark/score.ts";
import { DRILL_PASSAGES } from "../src/lib/training/drills/passages.ts";

describe("the drills' built-in passages", () => {
	it("are several short ones, so a run is not a repeat", () => {
		expect(DRILL_PASSAGES.length).toBeGreaterThanOrEqual(4);
		for (const passage of DRILL_PASSAGES) {
			const count = countWords(passage.text);
			expect(count, passage.id).toBeGreaterThanOrEqual(180);
			expect(count, passage.id).toBeLessThanOrEqual(320);
		}
	});

	it("each end with five questions of four different options", () => {
		expect(DRILL_PASSAGES.length).toBeGreaterThan(0);
		for (const passage of DRILL_PASSAGES) {
			expect(passage.questions, passage.id).toHaveLength(5);
			for (const question of passage.questions) {
				expect(new Set(question.options).size, question.q).toBe(4);
				expect([0, 1, 2, 3], question.q).toContain(question.correct);
			}
			expect(new Set(passage.questions.map((q) => q.q)).size).toBe(5);
		}
	});

	it("are not the Benchmark's, so practice does not teach the test", () => {
		expect(DRILL_PASSAGES.length).toBeGreaterThan(0);
		const ids = DRILL_PASSAGES.map((passage) => passage.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const passage of BENCHMARK_PASSAGES) {
			expect(ids).not.toContain(passage.id);
			expect(DRILL_PASSAGES.map((p) => p.title)).not.toContain(passage.title);
		}
	});
});
