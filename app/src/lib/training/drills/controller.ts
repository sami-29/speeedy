import { DOCUMENT_FORMAT_VERSION, type Document } from "@speeedy/contracts";
import { type Clock, createEngine, type Engine } from "@speeedy/engine";
import type { BenchmarkQuestion } from "../benchmark/passages.ts";
import { comprehensionScore, countWords } from "../benchmark/score.ts";
import { answered, askable, countCorrect, pickPassage } from "../quiz.ts";
import { type DrillKind, drillEngineSettings, SPRINT } from "./pacing.ts";
import type { Passage } from "./passages.ts";
import type { TrainingSettings } from "./settings.ts";

export type DrillPhase = "intro" | "playing" | "quiz" | "results";

export type DrillResult = {
	drill: DrillKind;
	/** The speed the passage was shown at, pauses, sprints and ramp counted in. */
	wpm: number;
	/** The speed the reader set. */
	setWpm: number;
	/** The speed of a sprint burst (sprints only). */
	sprintWpm?: number;
	/** Words per flash (chunk-width only). */
	chunkWidth?: number;
	comprehension: number;
	correct: number;
	questions: number;
	words: number;
	ramp: boolean;
};

export type DrillState = {
	phase: DrillPhase;
	/** The passage being read. It is set from Start, so nothing shows it before. */
	passage: { id: string; title: string; words: number } | null;
	/** The questions with their options in the order shown. Empty until the quiz. */
	questions: BenchmarkQuestion[];
	answers: (number | null)[];
	result: DrillResult | null;
};

export type Drill = {
	state(): DrillState;
	/** The Engine and its Document while the passage is on screen. */
	run(): { engine: Engine; doc: Document } | null;
	/** Opens a passage, paused on its first word. The view plays the Engine. */
	start(settings: TrainingSettings): void;
	/** Leaves the passage without a result. */
	stop(): void;
	answer(question: number, option: number): void;
	/** Scores the answers once every question has one. */
	submit(): DrillResult | undefined;
	/** Back to the intro; the next Start picks another passage. */
	again(): void;
};

/** A built-in passage as the Document the Engine reads: one paragraph block per paragraph. */
const documentOf = (text: string): Document => ({
	version: DOCUMENT_FORMAT_VERSION,
	blocks: text
		.split(/\n\s*\n/)
		.map((paragraph) => paragraph.trim())
		.filter(Boolean)
		.map((paragraph) => ({ kind: "paragraph", text: paragraph, spans: [] })),
});

/**
 * One paced drill: a built-in passage played by the Engine on `clock`, then its questions.
 * The speed it reports is read off the Timeline the Engine played.
 */
export function createDrill(options: {
	drill: DrillKind;
	passages: readonly Passage[];
	clock: Clock;
	random: () => number;
	/** Called when the Engine reaches the end and the questions open. */
	onChange?: () => void;
}): Drill {
	const { drill, passages, clock, random, onChange } = options;
	let phase: DrillPhase = "intro";
	let passage: Passage | null = null;
	let lastId: string | null = null;
	let open: { engine: Engine; doc: Document } | null = null;
	let stopListening: (() => void) | undefined;
	let used: TrainingSettings | null = null;
	let playedMs = 0;
	let questions: BenchmarkQuestion[] = [];
	let answers: (number | null)[] = [];
	let result: DrillResult | null = null;

	const close = () => {
		stopListening?.();
		stopListening = undefined;
		open?.engine.pause();
		open = null;
	};

	const reset = () => {
		close();
		phase = "intro";
		passage = null;
		questions = [];
		answers = [];
		result = null;
	};

	const finish = () => {
		if (phase !== "playing" || !passage || !open) return;
		// Read at the end: a pause and a new Play re-time the Frames still to come.
		playedMs = open.engine.timeline.totalMs;
		close();
		questions = askable(passage.questions, random);
		answers = questions.map(() => null);
		phase = "quiz";
		onChange?.();
	};

	return {
		state() {
			return {
				phase,
				passage: passage
					? {
							id: passage.id,
							title: passage.title,
							words: countWords(passage.text),
						}
					: null,
				questions,
				answers,
				result,
			};
		},

		run: () => open,

		start(settings) {
			if (phase !== "intro" || passages.length === 0) return;
			passage = pickPassage(passages, lastId, random);
			lastId = passage.id;
			used = { ...settings };
			const doc = documentOf(passage.text);
			const engine = createEngine({
				clock,
				document: doc,
				language: "en",
				settings: drillEngineSettings(drill, used),
			});
			open = { engine, doc };
			stopListening = engine.on("end", finish);
			phase = "playing";
		},

		stop() {
			if (phase === "playing") reset();
		},

		answer(question, option) {
			if (phase !== "quiz") return;
			answers = answered(questions, answers, question, option);
		},

		submit() {
			if (phase !== "quiz" || !passage || !used) return undefined;
			const correct = countCorrect(questions, answers);
			if (correct === undefined) return undefined;
			const words = countWords(passage.text);
			result = {
				drill,
				wpm: Math.round(words / (playedMs / 60_000)),
				setWpm: used.wpm,
				...(drill === "sprints"
					? { sprintWpm: Math.round(used.wpm * SPRINT.speedup) }
					: { chunkWidth: used.chunkWidth }),
				comprehension: comprehensionScore(correct, questions.length),
				correct,
				questions: questions.length,
				words,
				ramp: used.ramp,
			};
			phase = "results";
			return result;
		},

		again() {
			if (phase === "results") reset();
		},
	};
}
