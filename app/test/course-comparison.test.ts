import { describe, expect, it } from "vitest";
import type { TrainingResult } from "../src/lib/library/store.ts";
import {
	compareResults,
	courseComparison,
} from "../src/lib/training/course/comparison.ts";
import { courseProgress } from "../src/lib/training/course/progress.ts";

const first = { wpm: 200, comprehension: 60 };

describe("the wording of first against last", () => {
	it("calls a move of 20 points or more a change in understanding", () => {
		expect(compareResults(first, { wpm: 200, comprehension: 79 })).toBe("same");
		expect(compareResults(first, { wpm: 200, comprehension: 80 })).toBe(
			"better",
		);
		expect(compareResults(first, { wpm: 200, comprehension: 41 })).toBe("same");
		expect(compareResults(first, { wpm: 200, comprehension: 40 })).toBe(
			"lower",
		);
	});

	it("calls a move of 10% of the first speed or more a change in speed", () => {
		expect(compareResults(first, { wpm: 219, comprehension: 60 })).toBe("same");
		expect(compareResults(first, { wpm: 220, comprehension: 60 })).toBe(
			"better",
		);
		expect(compareResults(first, { wpm: 181, comprehension: 60 })).toBe("same");
		expect(compareResults(first, { wpm: 180, comprehension: 60 })).toBe(
			"lower",
		);
	});

	it("says faster but understood less when understanding fell and speed rose", () => {
		expect(compareResults(first, { wpm: 220, comprehension: 40 })).toBe(
			"faster-less",
		);
		expect(compareResults(first, { wpm: 500, comprehension: 0 })).toBe(
			"faster-less",
		);
		// Speed short of the threshold is not faster.
		expect(compareResults(first, { wpm: 219, comprehension: 40 })).toBe(
			"lower",
		);
	});

	it("calls understanding down any other way lower", () => {
		expect(compareResults(first, { wpm: 200, comprehension: 40 })).toBe(
			"lower",
		);
		expect(compareResults(first, { wpm: 100, comprehension: 20 })).toBe(
			"lower",
		);
	});

	it("calls understanding up better at any speed", () => {
		expect(compareResults(first, { wpm: 300, comprehension: 80 })).toBe(
			"better",
		);
		expect(compareResults(first, { wpm: 200, comprehension: 100 })).toBe(
			"better",
		);
		expect(compareResults(first, { wpm: 100, comprehension: 100 })).toBe(
			"better",
		);
	});

	it("lets speed decide when understanding is unchanged", () => {
		expect(compareResults(first, { wpm: 240, comprehension: 70 })).toBe(
			"better",
		);
		expect(compareResults(first, { wpm: 160, comprehension: 50 })).toBe(
			"lower",
		);
		expect(compareResults(first, { wpm: 205, comprehension: 70 })).toBe("same");
	});

	it("handles a first speed of zero without dividing by it", () => {
		const slow = { wpm: 0, comprehension: 50 };
		expect(compareResults(slow, { wpm: 0, comprehension: 50 })).toBe("same");
		expect(compareResults(slow, { wpm: 1, comprehension: 50 })).toBe("better");
	});
});

function lesson(
	number: number,
	completedAt: number,
	wpm: number,
	comprehension: number,
	id = `${number}-${completedAt}`,
): TrainingResult {
	return {
		id,
		kind: "lesson",
		completedAt,
		scores: {
			lesson: number,
			wpm,
			comprehension,
			passage: number === 1 ? 0 : 3,
		},
	};
}

const compare = (results: TrainingResult[]) =>
	courseComparison(courseProgress(results));

describe("the first and last results", () => {
	it("shows nothing until Lesson 7 is done", () => {
		expect(compare([])).toBeUndefined();
		expect(compare([lesson(1, 100, 200, 60)])).toBeUndefined();
	});

	it("sets the first Lesson 1 result beside the latest Lesson 7 result", () => {
		const results = [
			lesson(7, 900, 150, 50),
			lesson(1, 300, 999, 10),
			lesson(1, 100, 200, 60),
			lesson(7, 500, 999, 10),
		];
		const shown = compare(results);
		expect(shown).toMatchObject({
			state: "ready",
			first: { completedAt: 100, scores: { wpm: 200 } },
			latest: { completedAt: 900, scores: { wpm: 150 } },
			verdict: "lower",
		});
		expect(compare([...results].reverse())).toEqual(shown);
	});

	it("ignores malformed results", () => {
		const bad = { ...lesson(1, 50, 300, 90), scores: { lesson: 1 } };
		const shown = compare([
			bad,
			lesson(1, 100, 200, 60),
			lesson(7, 200, 200, 60),
		]);
		expect(shown).toMatchObject({
			state: "ready",
			first: { completedAt: 100 },
		});
	});

	it("breaks ties the same way whatever order Sync delivers", () => {
		const a = lesson(1, 100, 200, 60, "a");
		const b = lesson(1, 100, 300, 60, "b");
		const x = lesson(7, 200, 250, 60, "x");
		const y = lesson(7, 200, 150, 60, "y");
		const one = compare([a, b, x, y]);
		expect(one).toMatchObject({
			first: { id: "a" },
			latest: { id: "y" },
		});
		expect(compare([y, x, b, a])).toEqual(one);
	});

	it("needs Lesson 1 when Lesson 7 was done without it", () => {
		expect(compare([lesson(7, 200, 200, 60)])).toEqual({
			state: "needs-lesson-1",
		});
	});

	it("does not compare a Lesson 7 result from before the first Lesson 1", () => {
		expect(compare([lesson(7, 100, 200, 60), lesson(1, 200, 200, 60)])).toEqual(
			{
				state: "needs-lesson-7",
			},
		);
		expect(
			compare([lesson(7, 200, 200, 60), lesson(1, 200, 200, 60)]),
		).toMatchObject({
			state: "ready",
		});
	});
});
