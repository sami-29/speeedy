import { describe, expect, it } from "vitest";
import {
	compareChunks,
	remainingPassages,
	sprintStep,
	startSpeed,
} from "../src/lib/training/course/drills.ts";
import { DRILL_PASSAGES } from "../src/lib/training/drills/passages.ts";

describe("Course sprints", () => {
	it("starts just above Lesson 1, otherwise at the reader's speed", () => {
		expect(startSpeed("sprints", 350, 200)).toBe(220);
		expect(startSpeed("sprints", 350)).toBe(350);
		expect(startSpeed("sprints", 200, 40)).toBe(100);
		expect(startSpeed("sprints", 200, 1700)).toBe(1600);
	});
	it("steps the setting up by 20% after three of five, up to the ceiling", () => {
		expect(sprintStep({ setWpm: 220, wpm: 213, correct: 3 })).toEqual({
			next: 264,
		});
		expect(sprintStep({ setWpm: 1500, wpm: 1480, correct: 4 })).toEqual({
			next: 1600,
		});
		expect(sprintStep({ setWpm: 1600, wpm: 1550, correct: 4 })).toEqual({
			heldWpm: 1550,
		});
	});
	it("stops at the first miss, reporting actual speeds, including a miss on the first run", () => {
		const miss = { setWpm: 264, wpm: 259, correct: 2 };
		expect(sprintStep(miss)).toEqual({ missedWpm: 259 });
		expect(sprintStep(miss, 213)).toEqual({ heldWpm: 213, missedWpm: 259 });
	});
	it("finds no limit after two runs with at least three right", () => {
		expect(sprintStep({ setWpm: 264, wpm: 259, correct: 3 }, 213)).toEqual({
			heldWpm: 259,
		});
	});
	it("never draws the first sprint's passage again", () => {
		for (const first of DRILL_PASSAGES) {
			const rest = remainingPassages(first.id);
			expect(rest.length).toBeGreaterThan(0);
			expect(rest).not.toContain(first);
			expect(first.questions).toHaveLength(5);
		}
	});
});

it("tries pairs at the reader's usual pace and compares percentages only with a baseline", () => {
	expect(startSpeed("chunk-width", 350, 200)).toBe(200);
	expect(startSpeed("chunk-width", 350)).toBe(350);
	expect(compareChunks(60)).toBe("unknown");
	expect(compareChunks(60, 0)).toBe("higher");
	expect(compareChunks(60, 60)).toBe("same");
	expect(compareChunks(60, 70)).toBe("lower");
});
