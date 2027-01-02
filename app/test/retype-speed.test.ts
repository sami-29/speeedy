import { describe, expect, it } from "vitest";
import {
	accuracyPercent,
	createSpeedCalculator,
	IDLE_GAP_MS,
	MIN_RUN_WORDS,
	netWpm,
	type RetypeResult,
} from "../src/lib/retype/index.ts";

describe("retype speed calculations", () => {
	it("computes net WPM from correct characters, five to a word, over active time", () => {
		expect(netWpm(250, 30_000)).toBe(100);
		expect(netWpm(100, 60_000)).toBe(20);
		expect(netWpm(100, 0)).toBe(0);
		const calc = createSpeedCalculator({ now: () => 0 });
		calc.note({ correctChars: 250, typedChars: 250, words: 25 });
		expect(calc.numbers()).toEqual({
			wpm: 0,
			accuracy: 100,
			correctChars: 250,
			typedChars: 250,
			words: 25,
			activeMs: 0,
		});
	});

	it("reports accuracy as a percentage of typed characters", () => {
		expect(accuracyPercent(9, 10)).toBe(90);
		expect(accuracyPercent(0, 0)).toBe(0);
		const calc = createSpeedCalculator({ now: () => 0 });
		calc.note({ correctChars: 9, typedChars: 10, words: 2 }, 0);
		calc.note({ correctChars: 9, typedChars: 10, words: 2 }, 1_000);
		expect(calc.numbers().accuracy).toBe(90);
	});

	it("excludes idle gaps longer than five seconds, keeping exactly five", () => {
		let clock = 1_000;
		const calc = createSpeedCalculator({ now: () => clock });
		calc.note({ correctChars: 1, typedChars: 1, words: 0 });
		clock += 200;
		calc.note({ correctChars: 2, typedChars: 2, words: 0 });
		clock += IDLE_GAP_MS;
		calc.note({ correctChars: 3, typedChars: 3, words: 0 });
		clock += IDLE_GAP_MS + 1;
		calc.note({ correctChars: 4, typedChars: 4, words: 0 });
		expect(calc.activeMs()).toBe(200 + IDLE_GAP_MS);
	});

	it("ignores a clock that goes backwards", () => {
		let clock = 5_000;
		const calc = createSpeedCalculator({ now: () => clock });
		calc.note({ correctChars: 1, typedChars: 1, words: 0 });
		clock = 4_000;
		calc.note({ correctChars: 2, typedChars: 2, words: 0 });
		expect(calc.activeMs()).toBe(0);
		clock = 4_500;
		calc.note({ correctChars: 3, typedChars: 3, words: 0 });
		expect(calc.activeMs()).toBe(500);
	});

	it("saves no result before twenty words, and one from twenty on", () => {
		const calc = createSpeedCalculator({ now: () => 0 });
		calc.note({ correctChars: 50, typedChars: 50, words: 19 }, 0);
		calc.note({ correctChars: 100, typedChars: 100, words: 19 }, 1_000);
		expect(calc.result()).toBeNull();
		calc.note({ correctChars: 100, typedChars: 100, words: 20 }, 2_000);
		const result = calc.result();
		expect(result).not.toBeNull();
		expect(result?.words).toBe(20);
		expect(MIN_RUN_WORDS).toBe(20);
	});

	it("returns numbers only, with no text, title or document id", () => {
		const calc = createSpeedCalculator({ now: () => 0 });
		calc.note({ correctChars: 1, typedChars: 1, words: 0 }, 0);
		calc.note({ correctChars: 100, typedChars: 105, words: 20 }, 60_000);
		const result = calc.result() as RetypeResult;
		expect(
			Object.values(result).every((value) => typeof value === "number"),
		).toBe(true);
		expect(Object.keys(result).sort()).toEqual([
			"accuracy",
			"activeMs",
			"correctChars",
			"typedChars",
			"words",
			"wpm",
		]);
	});
});
