import type { TrainingResult } from "../../library/store.ts";
import { buildTrend, type Trend } from "../trend.ts";
import type { BenchmarkResult } from "./controller.ts";

/** The `kind` of a Training result the Benchmark saves. */
export const BENCHMARK_KIND = "benchmark";

export {
	TREND_POINTS,
	TREND_ROWS,
	type TrendPoint,
	type TrendRow,
} from "../trend.ts";
export type BenchmarkTrend = Trend;

/** Saves one result as a Training result. Nothing is ever dropped to make room. */
export async function saveBenchmarkResult(
	store: {
		addTrainingResult(result: {
			kind: string;
			scores: Record<string, number>;
		}): Promise<unknown>;
	},
	result: BenchmarkResult,
): Promise<void> {
	await store.addTrainingResult({
		kind: BENCHMARK_KIND,
		scores: {
			wpm: result.wpm,
			comprehension: result.comprehension,
			correct: result.correct,
			questions: result.questions,
			words: result.words,
		},
	});
}

/** The Benchmark results among Training results, shaped for the chart and the table. */
export function buildBenchmarkTrend(results: TrainingResult[]): BenchmarkTrend {
	return buildTrend(results, BENCHMARK_KIND);
}
