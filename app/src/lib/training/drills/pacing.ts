import type { EngineSettings } from "@speeedy/engine";
import {
	DEFAULT_READER_SETTINGS,
	engineSettings,
} from "../../reader/settings.ts";
import type { TrainingSettings } from "./settings.ts";

/** The paced drills. The id is also the `kind` of the Training results each saves. */
export type DrillKind = "sprints" | "chunk-width";

/** A speed sprint: the last 20 words of every 50 are read half as fast again. */
export const SPRINT = { everyWords: 50, words: 20, speedup: 1.5 } as const;

/** The ramp: start at 70% of the speed and reach it after 60 words. */
export const RAMP = { start: 0.7, words: 60 } as const;

/**
 * The engine settings of one run. The pauses are the reader's defaults, not the reader's own,
 * so results compare across runs and devices.
 */
export function drillEngineSettings(
	drill: DrillKind,
	settings: TrainingSettings,
): Partial<EngineSettings> {
	return {
		...engineSettings({
			...DEFAULT_READER_SETTINGS,
			wpm: settings.wpm,
			chunkSize: drill === "chunk-width" ? settings.chunkWidth : 1,
		}),
		...(drill === "sprints"
			? {
					sprintEveryWords: SPRINT.everyWords,
					sprintWords: SPRINT.words,
					sprintSpeedup: SPRINT.speedup,
				}
			: {}),
		...(settings.ramp
			? { rampSpanWords: RAMP.words, rampStart: RAMP.start, rampEnd: 1 }
			: {}),
	};
}
