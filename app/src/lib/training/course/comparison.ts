import type { TrainingResult } from "../../library/store.ts";
import type { courseProgress } from "./progress.ts";

type Scores = { wpm: number; comprehension: number };

export type Verdict = "better" | "same" | "lower" | "faster-less";

// Ten questions, so one question is ten points. Two is the least that is more than a slip.
const UNDERSTANDING_POINTS = 20;
// Of the first speed. Timing the same page twice rarely differs by this much.
const SPEED_SHARE = 0.1;

/** Understanding is what the Course is about, so it decides first. Speed breaks a tie. */
export function compareResults(first: Scores, latest: Scores): Verdict {
	const points = latest.comprehension - first.comprehension;
	const speed = latest.wpm - first.wpm;
	const speedMoved = Math.abs(speed) >= first.wpm * SPEED_SHARE && speed !== 0;
	const faster = speedMoved && speed > 0;
	const slower = speedMoved && speed < 0;
	if (points <= -UNDERSTANDING_POINTS) return faster ? "faster-less" : "lower";
	if (points >= UNDERSTANDING_POINTS) return "better";
	if (faster) return "better";
	if (slower) return "lower";
	return "same";
}

export type Comparison =
	| { state: "needs-lesson-1" }
	| { state: "needs-lesson-7" }
	| {
			state: "ready";
			first: TrainingResult;
			latest: TrainingResult;
			verdict: Verdict;
	  };

/** The first Lesson 1 result against the latest Lesson 7 result. Nothing until Lesson 7 is done. */
export function courseComparison({
	first,
	latest,
}: ReturnType<typeof courseProgress>): Comparison | undefined {
	const last = latest.get(7);
	if (!last) return undefined;
	const start = first.get(1);
	if (!start) return { state: "needs-lesson-1" };
	// A Lesson 7 from before Lesson 1 is no later result to set against it.
	if (last.completedAt < start.completedAt) return { state: "needs-lesson-7" };
	// Both Lessons only save results that carry a speed and a score.
	const [a, b] = [start.scores, last.scores];
	if (
		a.wpm === undefined ||
		a.comprehension === undefined ||
		b.wpm === undefined ||
		b.comprehension === undefined
	)
		return undefined;
	return {
		state: "ready",
		first: start,
		latest: last,
		verdict: compareResults(
			{ wpm: a.wpm, comprehension: a.comprehension },
			{ wpm: b.wpm, comprehension: b.comprehension },
		),
	};
}
