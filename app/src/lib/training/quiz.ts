import type { BenchmarkQuestion } from "./benchmark/passages.ts";

/** Fisher-Yates, so the right answer is not always in the same place. */
function shuffled<T>(items: readonly T[], random: () => number): T[] {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.min(i, Math.floor(random() * (i + 1)));
		[out[i], out[j]] = [out[j] as T, out[i] as T];
	}
	return out;
}

/** The questions with their options mixed, each `correct` pointing at the same text. */
export function askable(
	questions: readonly BenchmarkQuestion[],
	random: () => number,
): BenchmarkQuestion[] {
	return questions.map((question) => {
		const order = shuffled(
			question.options.map((_, index) => index),
			random,
		);
		return {
			q: question.q,
			options: order.map((index) => question.options[index] as string),
			correct: order.indexOf(question.correct),
		};
	});
}

/** One of the passages at random, not the one just read when there is another. */
export function pickPassage<T extends { id: string }>(
	passages: readonly T[],
	lastId: string | null,
	random: () => number,
): T {
	const others = passages.filter((passage) => passage.id !== lastId);
	const pool = others.length > 0 ? others : passages;
	const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
	return pool[index] as T;
}

/** The answers with `option` chosen for `question`, or unchanged for a choice not offered. */
export function answered(
	questions: readonly BenchmarkQuestion[],
	answers: (number | null)[],
	question: number,
	option: number,
): (number | null)[] {
	const asked = questions[question];
	if (!asked || !Number.isInteger(option)) return answers;
	if (option < 0 || option >= asked.options.length) return answers;
	return answers.map((each, i) => (i === question ? option : each));
}

/** How many answers are right, or undefined while a question has none. */
export function countCorrect(
	questions: readonly BenchmarkQuestion[],
	answers: readonly (number | null)[],
): number | undefined {
	if (answers.some((each) => each === null)) return undefined;
	return answers.filter((each, i) => each === questions[i]?.correct).length;
}
