import type { TrainingResult } from "../../library/store.ts";

// These are positions in BENCHMARK_PASSAGES, never positions within the smaller draw.
export const LESSON_1_PASSAGES = [0, 1, 2] as const;
export const LESSON_7_PASSAGES = [3, 4] as const;
const LESSON_NUMBERS = [1, 2, 3, 4, 5, 6, 7];

function validLesson({
	id,
	kind,
	scores,
	completedAt,
}: TrainingResult): boolean {
	if (
		kind !== "lesson" ||
		typeof id !== "string" ||
		!id ||
		!Number.isSafeInteger(completedAt) ||
		completedAt < 0 ||
		!scores ||
		!Object.values(scores).every(Number.isFinite)
	)
		return false;
	const { lesson, wpm, comprehension, passage } = scores;
	if (!LESSON_NUMBERS.includes(lesson)) return false;
	if (wpm !== undefined && (!Number.isSafeInteger(wpm) || wpm < 0))
		return false;
	if (
		comprehension !== undefined &&
		(!Number.isInteger(comprehension) ||
			comprehension < 0 ||
			comprehension > 100)
	)
		return false;
	if (lesson !== 1 && lesson !== 7) return true;

	const pool: readonly number[] =
		lesson === 1 ? LESSON_1_PASSAGES : LESSON_7_PASSAGES;
	return (
		pool.includes(passage) && wpm !== undefined && comprehension !== undefined
	);
}

/** Sync can deliver repeats out of order. Equal timestamps break ties the same way on both devices. */
export function courseProgress(results: readonly TrainingResult[]) {
	const latest = new Map<number, TrainingResult>();
	const first = new Map<number, TrainingResult>();
	for (const result of results) {
		if (!validLesson(result)) continue;
		const number = result.scores.lesson;
		const newest = latest.get(number);
		if (
			!newest ||
			result.completedAt > newest.completedAt ||
			(result.completedAt === newest.completedAt && result.id > newest.id)
		)
			latest.set(number, result);
		const oldest = first.get(number);
		if (
			!oldest ||
			result.completedAt < oldest.completedAt ||
			(result.completedAt === oldest.completedAt && result.id < oldest.id)
		)
			first.set(number, result);
	}
	return {
		latest,
		first,
		next: LESSON_NUMBERS.find((number) => !latest.has(number)),
	};
}

/** The passages a repeat of a Lesson may draw: not the one its latest saved result used. */
export function unusedPassages(
	results: readonly TrainingResult[],
	lesson: number,
	passages: readonly number[],
): readonly number[] {
	const used = courseProgress(results).latest.get(lesson)?.scores.passage;
	const rest = passages.filter((passage) => passage !== used);
	return rest.length > 0 ? rest : passages;
}
