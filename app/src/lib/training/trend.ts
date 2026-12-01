import { localDate } from "@speeedy/engine";
import type { TrainingResult } from "../library/store.ts";
import type { SpeedZoneId } from "../reader/zones.ts";
import { zoneFor } from "../reader/zones.ts";
import type { DrillResult } from "./drills/controller.ts";

/** How many results a chart plots. */
export const TREND_POINTS = 20;
/** How many results a table lists. */
export const TREND_ROWS = 10;

export type TrendPoint = {
	id: string;
	date: string;
	wpm: number;
	band: SpeedZoneId;
};
export type TrendRow = {
	id: string;
	date: string;
	wpm: number;
	comprehension: number;
	/** Words per flash, for chunk-width practice. */
	chunkWidth?: number;
};
export type Trend = {
	/** Every result of the drill on the device. */
	count: number;
	/** The latest results, oldest first, for the chart. */
	points: TrendPoint[];
	/** The latest results, newest first, for the table. */
	rows: TrendRow[];
};

/** Saves one drill result as a Training result. Nothing is ever dropped to make room. */
export async function saveDrillResult(
	store: {
		addTrainingResult(result: {
			kind: string;
			scores: Record<string, number>;
		}): Promise<unknown>;
	},
	result: DrillResult,
): Promise<void> {
	const { drill, ramp, ...numbers } = result;
	await store.addTrainingResult({
		kind: drill,
		scores: { ...numbers, ramp: ramp ? 1 : 0 },
	});
}

const isScore = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

/** One drill's results among all Training results, shaped for a chart and a table. */
export function buildTrend(results: TrainingResult[], kind: string): Trend {
	const read = results
		.filter((each) => each.kind === kind)
		.flatMap((each) => {
			const { wpm, comprehension, chunkWidth } = each.scores;
			if (!isScore(wpm) || !isScore(comprehension)) return [];
			return [
				{
					id: each.id,
					at: each.completedAt,
					date: localDate(each.completedAt),
					wpm,
					comprehension,
					...(isScore(chunkWidth) ? { chunkWidth } : {}),
				},
			];
		})
		.sort((a, b) => a.at - b.at);

	return {
		count: read.length,
		points: read.slice(-TREND_POINTS).map((each) => ({
			id: each.id,
			date: each.date,
			wpm: each.wpm,
			band: zoneFor(each.wpm).id,
		})),
		rows: read
			.slice(-TREND_ROWS)
			.reverse()
			.map(({ at, ...row }) => row),
	};
}
