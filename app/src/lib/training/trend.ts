import type { TrainingResult } from "../library/store.ts";
import type { SpeedZoneId } from "../reader/zones.ts";
import type { DrillResult } from "./drills/controller.ts";

export type Trend = {
	count: number;
	points: { id: string; date: string; wpm: number; band: SpeedZoneId }[];
	rows: {
		id: string;
		date: string;
		wpm: number;
		comprehension: number;
		chunkWidth?: number;
	}[];
};

export async function saveDrillResult(
	_store: {
		addTrainingResult(result: {
			kind: string;
			scores: Record<string, number>;
		}): Promise<unknown>;
	},
	_result: DrillResult,
): Promise<void> {
	throw new Error("not implemented");
}

export function buildTrend(_results: TrainingResult[], _kind: string): Trend {
	throw new Error("not implemented");
}
