import { clampWpm } from "../../reader/wpm.ts";
import type { DrillResult } from "../drills/controller.ts";
import type { DrillKind } from "../drills/pacing.ts";
import { DRILL_PASSAGES } from "../drills/passages.ts";

export function startSpeed(
	drill: DrillKind,
	reader: number,
	baseline?: number,
) {
	if (baseline === undefined) return clampWpm(reader);
	return clampWpm(drill === "sprints" ? baseline * 1.1 : baseline);
}

export function remainingPassages(firstId?: string) {
	return DRILL_PASSAGES.filter((passage) => passage.id !== firstId);
}

// Two passages leave time for ten questions. Step the setting, but report
// the speed the reader actually saw, including the bursts and pauses.
export function sprintStep(
	{ setWpm, wpm, correct }: Pick<DrillResult, "setWpm" | "wpm" | "correct">,
	previous?: number,
):
	| { next: number }
	| { heldWpm: number }
	| { missedWpm: number; heldWpm?: number } {
	if (correct < 3)
		return previous === undefined
			? { missedWpm: wpm }
			: { heldWpm: previous, missedWpm: wpm };
	const next = clampWpm(setWpm * 1.2);
	if (previous === undefined && next > setWpm) return { next };
	return { heldWpm: wpm };
}

export function compareChunks(score: number, baseline?: number) {
	if (baseline === undefined) return "unknown";
	if (score === baseline) return "same";
	return score > baseline ? "higher" : "lower";
}
