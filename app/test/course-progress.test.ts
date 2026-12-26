import { describe, expect, it } from "vitest";
import type { TrainingResult } from "../src/lib/library/store.ts";
import { courseProgress } from "../src/lib/training/course/progress.ts";

const baseline = { wpm: 240, comprehension: 70, passage: 0 };
function result(
	lesson: number,
	completedAt = 100,
	scores = {},
): TrainingResult {
	return {
		id: `${lesson}-${completedAt}`,
		kind: "lesson",
		completedAt,
		scores: { lesson, ...scores },
	};
}

describe("Course progress", () => {
	it("opens the first unfinished Lesson, even when it has no practice yet", () => {
		expect(courseProgress([]).next).toBe(1);
		expect(courseProgress([result(1, 100, baseline)]).next).toBe(2);
		expect(courseProgress([result(2)]).next).toBe(1);
	});

	it("keeps both devices' finished Lessons and skips them in order", () => {
		const phone = [result(1, 100, baseline), result(4)];
		const laptop = [result(2), result(4, 120)];
		const { latest, next } = courseProgress([...phone, ...laptop]);
		expect([...latest.keys()].sort()).toEqual([1, 2, 4]);
		expect(next).toBe(3);
	});

	it("uses the latest valid result, independent of Sync order", () => {
		const newer = result(1, 200, { ...baseline, passage: 2, wpm: 220 });
		const older = result(1, 100, baseline);
		for (const pair of [
			[older, newer],
			[newer, older],
		]) {
			expect(courseProgress([...pair, result(1, 300)]).latest.get(1)).toEqual(
				newer,
			);
		}
	});

	it("resolves simultaneous repeats the same way on both devices", () => {
		const a = { ...result(1, 100, baseline), id: "a" };
		const b = { ...result(1, 100, { ...baseline, passage: 1 }), id: "b" };
		expect(courseProgress([a, b]).latest.get(1)).toEqual(b);
		expect(courseProgress([b, a]).latest.get(1)).toEqual(b);
	});

	it("has no next Lesson when all seven are done", () => {
		const all = [
			result(1, 100, baseline),
			...[2, 3, 4, 5, 6].map((n) => result(n)),
			result(7, 700, { ...baseline, passage: 4 }),
		];
		expect(courseProgress(all).next).toBeUndefined();
	});

	it("ignores other kinds, unknown Lessons and malformed scores or dates", () => {
		const bad = [
			{ ...result(1, 100, baseline), kind: "benchmark" },
			result(-1),
			result(0),
			result(1.5),
			result(8),
			result(Number.NaN),
			result(2, Number.NaN),
			result(2, -1),
			{ ...result(2), id: "" },
			result(2, 100, { wpm: -200 }),
			result(3, 100, { comprehension: 120 }),
			result(2, 100, { title: "private" }),
			{ ...result(2), scores: null } as unknown as TrainingResult,
			result(1),
			result(1, 100, { ...baseline, passage: 3 }),
			result(7, 100, { ...baseline, passage: 1 }),
			result(1, 100, { ...baseline, passage: 0.5 }),
			result(1, 100, { ...baseline, comprehension: 101 }),
			result(1, 100, { ...baseline, wpm: -1 }),
			result(1, 100, { ...baseline, wpm: Number.POSITIVE_INFINITY }),
		];
		expect(courseProgress(bad).latest.size).toBe(0);
		expect(courseProgress(bad).next).toBe(1);
	});
});
