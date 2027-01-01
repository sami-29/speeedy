import {
	type AiProvenance,
	BAD_QUESTION_REASONS,
	type BadQuestionReason,
	type Position,
	QUIZ_EVIDENCE_CHARS,
	QUIZ_OPTION_CHARS,
	QUIZ_QUESTION_CHARS,
	QUIZ_QUESTIONS_KEPT,
	type QuizQuestion,
} from "@speeedy/contracts";
import { isRecord } from "../device-storage.ts";
import type { AiCache, CacheItem } from "./cache.ts";
import { readProvenance, readQuestion } from "./client.ts";
import { countScore } from "./quiz-after.ts";

/**
 * Quizzes kept on this device so one can be opened again without using an action. They hold
 * the reader's own text (the questions and the sentences that prove them), so they live only in
 * the AI cache: never synced, never in the backup file, and removed with their document.
 */

/** The most quizzes kept for one document: the oldest go first. */
export const SAVED_QUIZZES_PER_DOCUMENT = 10;

/** What the reader did the first time through, settled when they left the quiz. */
export type Attempt = {
	/** The option chosen for each question, or null for one left unanswered. */
	answers: (number | null)[];
	thrown: { question: number; reason: BadQuestionReason }[];
	right: number;
	counted: number;
};

export type SavedQuiz = {
	id: string;
	/** The document's content hash: what ties it to the text it came from. */
	contentHash: string;
	savedAt: number;
	language: string;
	/** The first words of the passage, to tell this quiz from another of the same document. */
	lead: string;
	/** Where the passage began. */
	start: Position;
	/** The speed the passage was read at, or null when it is not known. */
	wpm: number | null;
	questions: QuizQuestion[];
	/** Where each sentence the AI used was found when the quiz was made, or null. */
	places: (Position | null)[];
	/** Machine-readable origin mark; absent on quizzes saved before ticket 160. */
	provenance?: AiProvenance;
	/** Absent until the reader has scored it once. */
	attempt?: Attempt;
};

/** What a new quiz needs to be kept. */
export type NewQuiz = Omit<SavedQuiz, "id" | "savedAt" | "attempt">;

type Env = { cache: AiCache; now?: () => number; newId?: () => string };

const isCount = (value: unknown): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= 0;

const readPosition = (value: unknown): Position | undefined =>
	isRecord(value) && isCount(value.block) && isCount(value.offset)
		? { block: value.block, offset: value.offset }
		: undefined;

/** Text a reader can be shown: not empty, and no longer than the quiz rules allow. */
const fits = (text: string, max: number) =>
	text.trim() !== "" && text.length <= max;

/**
 * The questions as the quiz rules keep them: each fits, and no question or option repeats,
 * as the quiz view keys its lists by their text.
 */
function soundQuestions(questions: readonly QuizQuestion[]): boolean {
	if (new Set(questions.map((each) => each.q)).size !== questions.length)
		return false;
	return questions.every(
		(each) =>
			fits(each.q, QUIZ_QUESTION_CHARS) &&
			fits(each.evidence, QUIZ_EVIDENCE_CHARS) &&
			each.options.every((option) => fits(option, QUIZ_OPTION_CHARS)) &&
			new Set(each.options).size === each.options.length,
	);
}

/** A first attempt, when its numbers are the ones its answers and marks give. */
function readAttempt(
	value: unknown,
	questions: readonly QuizQuestion[],
): Attempt | undefined {
	const total = questions.length;
	if (!isRecord(value)) return undefined;
	const { answers, thrown, right, counted } = value;
	if (
		!Array.isArray(answers) ||
		answers.length !== total ||
		!answers.every((each) => each === null || (isCount(each) && each < 4))
	)
		return undefined;
	if (!Array.isArray(thrown)) return undefined;
	const marks: Attempt["thrown"] = [];
	for (const mark of thrown) {
		if (
			!isRecord(mark) ||
			!isCount(mark.question) ||
			mark.question >= total ||
			!(BAD_QUESTION_REASONS as readonly unknown[]).includes(mark.reason)
		)
			return undefined;
		marks.push({
			question: mark.question,
			reason: mark.reason as BadQuestionReason,
		});
	}
	const out = new Set(marks.map((mark) => mark.question));
	if (out.size !== marks.length) return undefined;
	const score = countScore(
		questions.map((each) => each.answer),
		answers as (number | null)[],
		out,
	);
	if (right !== score.right || counted !== score.counted) return undefined;
	return {
		answers: answers as (number | null)[],
		thrown: marks,
		right,
		counted,
	};
}

/** A saved quiz from what the cache holds, or nothing when it is damaged. */
function readQuiz(item: CacheItem): SavedQuiz | undefined {
	if (item.kind !== "quiz" || !isRecord(item.data)) return undefined;
	const { language, lead, start, wpm, questions, places, provenance, attempt } =
		item.data;
	if (typeof language !== "string" || typeof lead !== "string")
		return undefined;
	const began = readPosition(start);
	if (!began) return undefined;
	if (wpm !== null && !(isCount(wpm) && wpm > 0)) return undefined;
	if (!Array.isArray(questions) || questions.length !== QUIZ_QUESTIONS_KEPT)
		return undefined;
	const read = questions.map(readQuestion);
	if (read.some((each) => each === undefined)) return undefined;
	if (!soundQuestions(read as QuizQuestion[])) return undefined;
	if (!Array.isArray(places) || places.length !== questions.length)
		return undefined;
	const where = places.map((each) =>
		each === null ? null : readPosition(each),
	);
	if (where.some((each) => each === undefined)) return undefined;
	const quiz: SavedQuiz = {
		id: item.id,
		contentHash: item.contentHash,
		savedAt: item.savedAt,
		language,
		lead,
		start: began,
		wpm,
		questions: read as QuizQuestion[],
		places: where as (Position | null)[],
	};
	if (provenance !== undefined) {
		const validProvenance = readProvenance(provenance, "quiz");
		if (!validProvenance) return undefined;
		quiz.provenance = validProvenance;
	}
	if (attempt !== undefined) {
		const settled = readAttempt(attempt, quiz.questions);
		if (!settled) return undefined;
		quiz.attempt = settled;
	}
	return quiz;
}

/** Keeps a quiz made just now. Nothing when the cache would not keep it. */
export async function saveQuiz(
	{ cache, now = Date.now, newId = () => crypto.randomUUID() }: Env,
	quiz: NewQuiz,
): Promise<SavedQuiz | undefined> {
	if (quiz.contentHash === "") return undefined;
	const saved: SavedQuiz = { ...quiz, id: newId(), savedAt: now() };
	const { id, contentHash, savedAt, ...data } = saved;
	if (!(await cache.put({ id, kind: "quiz", contentHash, savedAt, data })))
		return undefined;
	// The cap removes the oldest of the others, never the quiz just made, whatever the clock.
	const others = (await cache.byHash(contentHash, "quiz")).filter(
		(each) => each.id !== id,
	);
	for (const old of others.slice(SAVED_QUIZZES_PER_DOCUMENT - 1)) {
		await cache.remove(old.id);
	}
	return saved;
}

/** One document's saved quizzes, the newest first. A damaged one is skipped. */
export async function listQuizzes(
	cache: AiCache,
	contentHash: string,
): Promise<SavedQuiz[]> {
	const items = await cache.byHash(contentHash, "quiz");
	return items.flatMap((item) => {
		const quiz = readQuiz(item);
		return quiz ? [quiz] : [];
	});
}

/**
 * Keeps the first attempt at a quiz. `first`: it is on record now, so its result is to be
 * saved. `again`: an attempt was on record already, and is left alone. `unknown`: the quiz
 * is no longer kept (its document went, or the cache failed): nothing is written.
 */
export async function recordAttempt(
	cache: AiCache,
	id: string,
	attempt: Attempt,
): Promise<"first" | "again" | "unknown"> {
	const item = await cache.get(id);
	if (!item || !isRecord(item.data) || item.kind !== "quiz") return "unknown";
	if (item.data.attempt !== undefined) return "again";
	const kept = await cache.put({ ...item, data: { ...item.data, attempt } });
	return kept ? "first" : "unknown";
}
