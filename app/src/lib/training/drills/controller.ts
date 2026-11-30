import type { Document } from "@speeedy/contracts";
import type { Clock, Engine } from "@speeedy/engine";
import type { BenchmarkQuestion } from "../benchmark/passages.ts";
import type { DrillKind } from "./pacing.ts";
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
	passage: { id: string; title: string; words: number } | null;
	questions: BenchmarkQuestion[];
	answers: (number | null)[];
	result: DrillResult | null;
};

export type Drill = {
	state(): DrillState;
	/** The Engine and its Document while the passage is on screen. */
	run(): { engine: Engine; doc: Document } | null;
	start(settings: TrainingSettings): void;
	stop(): void;
	answer(question: number, option: number): void;
	submit(): DrillResult | undefined;
	again(): void;
};

export function createDrill(_options: {
	drill: DrillKind;
	passages: readonly Passage[];
	clock: Clock;
	random: () => number;
	/** Called when the Engine reaches the end and the questions open. */
	onChange?: () => void;
}): Drill {
	throw new Error("not implemented");
}
