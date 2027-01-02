import { describe, expect, it } from "vitest";
import {
	countScore,
	passageWpm,
	quizResult,
	SUGGEST_MAX_WPM,
	scoreBand,
	suggestSpeed,
} from "../src/lib/ai/quiz-after.ts";

describe("countScore", () => {
	const correct = [0, 1, 2, 3, 0];

	it("counts the right answers out of every question", () => {
		expect(countScore(correct, [0, 1, 2, 3, 0], [])).toEqual({
			right: 5,
			counted: 5,
		});
		expect(countScore(correct, [0, 0, 0, 0, 1], [])).toEqual({
			right: 1,
			counted: 5,
		});
	});

	it("takes a thrown-out question out of both numbers", () => {
		expect(countScore(correct, [0, 0, 2, 3, 0], [1])).toEqual({
			right: 4,
			counted: 4,
		});
		expect(countScore(correct, [0, 1, 2, 3, 0], [0])).toEqual({
			right: 4,
			counted: 4,
		});
	});

	it("counts an unanswered question as not right", () => {
		expect(countScore(correct, [0, null, 2, null, 0], [])).toEqual({
			right: 3,
			counted: 5,
		});
	});

	it("counts nothing when every question is thrown out", () => {
		expect(countScore(correct, [0, 1, 2, 3, 0], [0, 1, 2, 3, 4])).toEqual({
			right: 0,
			counted: 0,
		});
	});

	it("ignores a question number that is not there, and a repeat", () => {
		expect(countScore(correct, [0, 1, 2, 3, 0], [9, -1, 1.5, 1, 1])).toEqual({
			right: 4,
			counted: 4,
		});
	});
});

describe("scoreBand", () => {
	it("names the share right, in four bands", () => {
		expect(scoreBand(0, 5)).toBe("0-40");
		expect(scoreBand(2, 5)).toBe("0-40"); // 40%
		expect(scoreBand(3, 5)).toBe("41-79"); // 60%
		expect(scoreBand(3, 4)).toBe("41-79"); // 75%
		expect(scoreBand(4, 5)).toBe("80-99"); // 80%
		expect(scoreBand(4, 4)).toBe("100");
		expect(scoreBand(1, 1)).toBe("100");
	});

	it("has no band when nothing was counted", () => {
		expect(scoreBand(0, 0)).toBeUndefined();
	});
});

describe("suggestSpeed", () => {
	const ask = (right: number, counted: number, wpm: number, usesWpm = true) =>
		suggestSpeed({ right, counted, wpm, usesWpm });

	it("offers a speed 10% slower at 40% right or less", () => {
		expect(ask(0, 5, 300)).toEqual({ wpm: 270, direction: "slower" });
		expect(ask(2, 5, 300)).toEqual({ wpm: 270, direction: "slower" });
		expect(ask(1, 3, 300)).toEqual({ wpm: 270, direction: "slower" }); // 33%
		expect(ask(0, 1, 300)).toEqual({ wpm: 270, direction: "slower" });
	});

	it("offers nothing slower above 40% right", () => {
		expect(ask(3, 5, 300)).toBeUndefined();
		expect(ask(2, 4, 300)).toBeUndefined(); // 50%
		expect(ask(1, 2, 300)).toBeUndefined();
		expect(ask(5, 12, 300)).toBeUndefined(); // 41.7%
		expect(ask(4, 10, 300)).toEqual({ wpm: 270, direction: "slower" }); // 40%
	});

	it("rounds to the speed control's step of 10", () => {
		expect(ask(0, 5, 250)).toEqual({ wpm: 230, direction: "slower" }); // 225
		expect(ask(0, 5, 305)).toEqual({ wpm: 270, direction: "slower" }); // 274.5
		expect(ask(4, 4, 250)).toEqual({ wpm: 260, direction: "faster" }); // 262.5
		expect(ask(4, 4, 300)).toEqual({ wpm: 320, direction: "faster" }); // 315
	});

	it("offers 5% faster when every counted question is right, with at least four", () => {
		expect(ask(5, 5, 400)).toEqual({ wpm: 420, direction: "faster" });
		expect(ask(4, 4, 400)).toEqual({ wpm: 420, direction: "faster" });
	});

	it("offers nothing faster with fewer than four questions counted", () => {
		expect(ask(3, 3, 300)).toBeUndefined();
		expect(ask(2, 2, 300)).toBeUndefined();
		expect(ask(1, 1, 300)).toBeUndefined();
	});

	it("offers nothing faster when one counted question is wrong", () => {
		expect(ask(4, 5, 300)).toBeUndefined();
	});

	it("never goes above 450", () => {
		expect(SUGGEST_MAX_WPM).toBe(450);
		expect(ask(5, 5, 440)).toEqual({ wpm: 450, direction: "faster" });
		expect(ask(5, 5, 430)).toEqual({ wpm: 450, direction: "faster" }); // 451.5
		expect(ask(5, 5, 420)).toEqual({ wpm: 440, direction: "faster" }); // 441
	});

	it("offers nothing when the capped speed is the speed already", () => {
		expect(ask(5, 5, 450)).toBeUndefined();
	});

	it("offers nothing faster to a reader already above 450", () => {
		expect(ask(5, 5, 451)).toBeUndefined();
		expect(ask(5, 5, 600)).toBeUndefined();
		expect(ask(5, 5, 1600)).toBeUndefined();
	});

	it("still offers slower to a reader above 450", () => {
		expect(ask(0, 5, 600)).toEqual({ wpm: 540, direction: "slower" });
	});

	it("offers nothing when rounding leaves the speed unchanged", () => {
		expect(ask(0, 5, 50)).toBeUndefined();
		expect(ask(5, 5, 50)).toBeUndefined();
	});

	it("never goes under the slowest speed", () => {
		expect(ask(0, 5, 51)).toEqual({ wpm: 50, direction: "slower" }); // 45.9
		expect(ask(0, 5, 60)).toEqual({ wpm: 50, direction: "slower" }); // 54
		expect(ask(0, 5, 105)).toEqual({ wpm: 90, direction: "slower" }); // 94.5
		expect(ask(0, 5, 108)).toEqual({ wpm: 100, direction: "slower" }); // 97.2
		expect(ask(0, 5, 110)).toEqual({ wpm: 100, direction: "slower" }); // 99
	});

	it("offers nothing in a mode where a voice sets the pace", () => {
		expect(ask(0, 5, 300, false)).toBeUndefined();
		expect(ask(5, 5, 300, false)).toBeUndefined();
	});

	it("offers nothing when nothing was counted", () => {
		expect(ask(0, 0, 300)).toBeUndefined();
	});

	it("offers nothing for a speed that is not a speed", () => {
		expect(ask(0, 5, Number.NaN)).toBeUndefined();
		expect(ask(0, 5, 0)).toBeUndefined();
		expect(ask(0, 5, -50)).toBeUndefined();
		expect(ask(0, 5, Number.POSITIVE_INFINITY)).toBeUndefined();
	});

	it("follows the questions thrown out", () => {
		expect(ask(2, 5, 300)).toBeDefined();
		expect(ask(2, 4, 300)).toBeUndefined();
		expect(ask(4, 5, 300)).toBeUndefined();
		expect(ask(4, 4, 300)).toEqual({ wpm: 320, direction: "faster" });
	});
});

describe("passageWpm", () => {
	it("is the words over the minutes played, rounded", () => {
		expect(passageWpm(300, 60_000)).toBe(300);
		expect(passageWpm(1_000, 240_000)).toBe(250);
		expect(passageWpm(1_001, 240_000)).toBe(250); // 250.25
		expect(passageWpm(1_003, 240_000)).toBe(251); // 250.75
	});

	it("has no speed when no time was played", () => {
		expect(passageWpm(300, 0)).toBeUndefined();
		expect(passageWpm(300, -5)).toBeUndefined();
		expect(passageWpm(300, Number.NaN)).toBeUndefined();
	});

	it("has no speed for no words", () => {
		expect(passageWpm(0, 60_000)).toBeUndefined();
		expect(passageWpm(Number.NaN, 60_000)).toBeUndefined();
	});

	it("has no speed when it rounds to nothing", () => {
		expect(passageWpm(1, 10 * 60 * 60_000)).toBeUndefined();
	});
});

describe("quizResult", () => {
	it("is a quiz-me Training result with the speed and the share right", () => {
		expect(quizResult({ right: 3, counted: 5, wpm: 280 })).toEqual({
			kind: "quiz-me",
			scores: { wpm: 280, comprehension: 60 },
		});
		expect(quizResult({ right: 2, counted: 3, wpm: 280 })?.scores).toEqual({
			wpm: 280,
			comprehension: 67,
		});
	});

	it("is nothing when no question counted", () => {
		expect(quizResult({ right: 0, counted: 0, wpm: 280 })).toBeUndefined();
	});

	it("is nothing when the speed over the passage is not known", () => {
		expect(
			quizResult({ right: 3, counted: 5, wpm: undefined }),
		).toBeUndefined();
	});

	it("carries numbers only", () => {
		const result = quizResult({ right: 5, counted: 5, wpm: 300 });
		expect(Object.keys(result?.scores ?? {}).sort()).toEqual([
			"comprehension",
			"wpm",
		]);
	});
});

// Attacks from the adversarial gate on ticket 115: the suggested speed at every speed the
// control offers, against integer arithmetic worked by hand rather than the code's own floats.
describe("the suggested speed, at every speed", () => {
	// Slower: 90% of the speed, to the nearest 10, a half going up. 90% of w is 9w/100 tens, and
	// rounding half up is floor((9w + 50) / 100). Faster: 105% is 21w/200 tens: floor((21w + 100) / 200).
	it("is 10% less, rounded half up to the step, from 50 to 1,600 words a minute", () => {
		for (let wpm = 50; wpm <= 1600; wpm++) {
			const want = Math.max(50, Math.floor((9 * wpm + 50) / 100) * 10);
			expect(
				suggestSpeed({ right: 0, counted: 5, wpm, usesWpm: true })?.wpm,
				`slower from ${wpm}`,
			).toBe(want < wpm ? want : undefined);
		}
	});

	it("is 5% more, rounded half up to the step, and never above 450", () => {
		for (let wpm = 50; wpm <= 1600; wpm++) {
			const rounded = Math.floor((21 * wpm + 100) / 200) * 10;
			const want = wpm >= 450 ? undefined : Math.min(450, rounded);
			const got = suggestSpeed({ right: 5, counted: 5, wpm, usesWpm: true });
			expect(got?.wpm, `faster from ${wpm}`).toBe(
				want !== undefined && want > wpm ? want : undefined,
			);
		}
	});

	it("is 40% right or less for slower, and four counted for faster", () => {
		const slow = (right: number, counted: number) =>
			suggestSpeed({ right, counted, wpm: 300, usesWpm: true })?.direction;
		expect(slow(2, 5)).toBe("slower");
		expect(slow(3, 7)).toBeUndefined();
		expect(slow(1, 2)).toBeUndefined();
		expect(slow(0, 1)).toBe("slower");
		expect(slow(4, 4)).toBe("faster");
		expect(slow(3, 3)).toBeUndefined();
		expect(slow(0, 0)).toBeUndefined();
	});
});
