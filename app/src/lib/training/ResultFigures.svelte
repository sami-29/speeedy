<script lang="ts">
import { formatNumber } from "@speeedy/engine";
import { m } from "#lib/paraglide/messages.js";

// The two numbers a drill ends with: the speed, and how much of the passage was taken in.
let {
	testid,
	wpm,
	comprehension,
	correct,
	questions,
}: {
	testid: string;
	wpm: number;
	comprehension: number;
	correct: number;
	questions: number;
} = $props();
</script>

<div class="mt-s-3 grid gap-s-3 sm:grid-cols-2">
	<div>
		<p class="label text-ink-2">{m.benchmark_wpm_label()}</p>
		<p class="figure">
			<span data-testid="{testid}-wpm">{formatNumber(wpm)}</span>
			<span class="figure-unit">{m.benchmark_wpm_unit()}</span>
		</p>
	</div>
	<div>
		<p class="label text-ink-2">{m.benchmark_comprehension_label()}</p>
		<p class="figure">
			<span data-testid="{testid}-comprehension">{comprehension}</span>
			<span class="figure-unit">%</span>
		</p>
		<p class="label mt-s-1" data-testid="{testid}-correct">
			{m.benchmark_correct({ correct, total: questions })}
		</p>
	</div>
</div>

<style>
	.figure {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: var(--spacing-s-1);
		margin: 0;
		font-size: clamp(4.5rem, 3.5rem + 5vw, 8rem);
		font-weight: 830;
		line-height: 0.9;
		letter-spacing: -0.05em;
		font-variation-settings: "wdth" 112;
	}

	.figure-unit {
		font-size: clamp(1.25rem, 1rem + 1vw, 1.75rem);
		font-weight: 650;
		letter-spacing: 0;
		font-variation-settings: "wdth" 100;
	}
</style>
