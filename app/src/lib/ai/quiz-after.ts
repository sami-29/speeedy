import type { QuizScoreBand } from "@speeedy/contracts";
import { WPM_MAX, WPM_MIN, WPM_STEP } from "../reader/wpm.ts";

/** 40% right or less: a speed 10% slower is offered. */
const SLOWER_AT_OR_BELOW = 40;
const SLOWER_FACTOR = 0.9;
/** All right, with at least this many counted: a speed 5% faster is offered. */
const FASTER_MIN_COUNTED = 4;
const FASTER_FACTOR = 1.05;
/** A suggestion never takes a reader above this speed. */
export const SUGGEST_MAX_WPM = 450;

/** The kind of Training result a finished quiz is saved as. */
export const QUIZ_KIND = "quiz-me";

export type Score = { right: number; counted: number };

/**
 * The score of a quiz: the questions answered right out of the ones that count. A question
 * the reader threw out leaves both numbers; one never answered counts as not right.
 */
export function countScore(
	correct: readonly number[],
	answers: readonly (number | null | undefined)[],
	thrownOut: Iterable<number>,
): Score {
	const out = new Set<number>();
	for (const each of thrownOut) {
		if (Number.isInteger(each) && each >= 0 && each < correct.length)
			out.add(each);
	}
	let right = 0;
	let counted = 0;
	for (let i = 0; i < correct.length; i++) {
		if (out.has(i)) continue;
		counted++;
		if (answers[i] === correct[i]) right++;
	}
	return { right, counted };
}

/** Which band of the share right a score is in, or nothing when no question counted. */
export function scoreBand(
	right: number,
	counted: number,
): QuizScoreBand | undefined {
	if (counted <= 0) return undefined;
	if (right >= counted) return "100";
	if (right * 100 <= SLOWER_AT_OR_BELOW * counted) return "0-40";
	return right * 100 < 80 * counted ? "41-79" : "80-99";
}

export type Suggestion = { wpm: number; direction: "slower" | "faster" };

const toStep = (wpm: number) => Math.round(wpm / WPM_STEP) * WPM_STEP;

/**
 * A speed to offer after a quiz, or nothing. Slower at 40% right or less; faster when every
 * counted question is right and at least four were counted, never above 450. Both are rounded
 * to the speed control's step. Nothing when rounding leaves the speed as it is, when a
 * reader above 450 would go faster, or where a voice sets the pace.
 */
export function suggestSpeed({
	right,
	counted,
	wpm,
	usesWpm,
}: Score & { wpm: number; usesWpm: boolean }): Suggestion | undefined {
	if (!usesWpm || counted <= 0) return undefined;
	if (!Number.isFinite(wpm) || wpm <= 0) return undefined;
	if (right * 100 <= SLOWER_AT_OR_BELOW * counted) {
		const next = Math.max(WPM_MIN, toStep(wpm * SLOWER_FACTOR));
		return next < wpm ? { wpm: next, direction: "slower" } : undefined;
	}
	if (right >= counted && counted >= FASTER_MIN_COUNTED) {
		if (wpm >= SUGGEST_MAX_WPM) return undefined;
		const next = Math.min(
			SUGGEST_MAX_WPM,
			WPM_MAX,
			Math.max(WPM_MIN, toStep(wpm * FASTER_FACTOR)),
		);
		return next > wpm ? { wpm: next, direction: "faster" } : undefined;
	}
	return undefined;
}

/** The speed measured over the passage: its words over the minutes played, or nothing. */
export function passageWpm(
	words: number,
	playedMs: number,
): number | undefined {
	if (!Number.isFinite(words) || words <= 0) return undefined;
	if (!Number.isFinite(playedMs) || playedMs <= 0) return undefined;
	const wpm = Math.round(words / (playedMs / 60_000));
	return Number.isFinite(wpm) && wpm >= 1 ? wpm : undefined;
}

/**
 * The Training result a finished quiz is saved as: numbers only. Nothing when no question
 * counted, or when the speed over the passage is not known.
 */
export function quizResult({
	right,
	counted,
	wpm,
}: Score & { wpm: number | undefined }):
	| { kind: typeof QUIZ_KIND; scores: { wpm: number; comprehension: number } }
	| undefined {
	if (counted <= 0 || wpm === undefined) return undefined;
	return {
		kind: QUIZ_KIND,
		scores: { wpm, comprehension: Math.round((right / counted) * 100) },
	};
}
