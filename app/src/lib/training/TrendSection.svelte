<script lang="ts">
import { formatNumber } from "@speeedy/engine";
import { m } from "#lib/paraglide/messages.js";
import SpeedChart from "#lib/stats/SpeedChart.svelte";
import { dayLabel } from "./date.ts";
import type { Trend } from "./trend.ts";

// One drill's results on this device: a chart of the speeds and a table of the latest ones.
let {
	testid,
	trend,
	countText,
	chartLabel,
	chartNote,
	chunks = false,
	note = m.benchmark_results_note(),
}: {
	testid: string;
	/** Undefined while the results load, or when the device's storage cannot be read. */
	trend: Trend | undefined;
	countText: (count: string) => string;
	/** The chart for a screen reader: how many points, and the latest speed. */
	chartLabel: (count: number, latest: number) => string;
	chartNote: string;
	/** Show the words per flash of each run (chunk-width practice). */
	chunks?: boolean;
	/** Where these results are kept. */
	note?: string;
} = $props();
</script>

<section class="mt-s-5" aria-labelledby="{testid}-results-title" data-testid="{testid}-trend">
	<h2 id="{testid}-results-title" class="title">{m.benchmark_results_title()}</h2>
	<div class="rule-heavy mt-s-2 pt-s-2">
		{#if trend && trend.count > 0}
			<p class="label" data-testid="{testid}-count">{countText(formatNumber(trend.count))}</p>
			<div class="mt-s-2">
				<SpeedChart
					points={trend.points}
					label={chartLabel(trend.points.length, trend.points[trend.points.length - 1]?.wpm ?? 0)}
				/>
				<p class="caption mt-s-1 text-ink-2">{chartNote}</p>
			</div>
			<table class="mt-s-3 w-full border-collapse text-left">
				<caption class="sr-only">{m.benchmark_results_title()}</caption>
				<thead>
					<tr>
						<th scope="col" class="caption py-s-1 pr-s-2">{m.benchmark_col_date()}</th>
						{#if chunks}
							<th scope="col" class="caption py-s-1 pr-s-2 text-right">{m.drill_col_words()}</th>
						{/if}
						<th scope="col" class="caption py-s-1 pr-s-2 text-right">{m.benchmark_col_wpm()}</th>
						<th scope="col" class="caption py-s-1 text-right">{m.benchmark_col_comprehension()}</th>
					</tr>
				</thead>
				<tbody>
					{#each trend.rows as row (row.id)}
						<tr class="border-t-2 border-rule" data-testid="{testid}-row">
							<td class="py-s-1 pr-s-2 whitespace-nowrap">{dayLabel(row.date)}</td>
							{#if chunks}
								<td class="py-s-1 pr-s-2 text-right">{row.chunkWidth}</td>
							{/if}
							<td class="py-s-1 pr-s-2 text-right">{row.wpm}</td>
							<td class="py-s-1 text-right">{row.comprehension}%</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{:else if trend}
			<p class="caption text-ink-2" data-testid="{testid}-empty">{m.benchmark_results_empty()}</p>
		{/if}
		<p class="caption mt-s-2 text-ink-2">{note}</p>
	</div>
</section>
