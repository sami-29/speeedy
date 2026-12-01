<script lang="ts">
import { formatNumber } from "@speeedy/engine";
import { onMount } from "svelte";
import { library } from "#lib/library/instance.ts";
import type { TrainingResult } from "#lib/library/store.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { dayLabel } from "#lib/training/date.ts";
import { trainingDrills } from "#lib/training/registry.ts";
import { buildTrend } from "#lib/training/trend.ts";

// The Training hub: every drill in the registry, its latest result, and the way to it. A
// drill's id is also the `kind` of the Training results it saves.
const copy: Record<
	string,
	{ href: string; name: () => string; about: () => string; open: () => string }
> = {
	benchmark: {
		href: "/reading-speed-test",
		name: m.training_benchmark_name,
		about: m.training_benchmark_about,
		open: m.training_benchmark_open,
	},
	sprints: {
		href: "/training/sprints",
		name: m.training_sprints_name,
		about: m.training_sprints_about,
		open: m.training_sprints_open,
	},
	"chunk-width": {
		href: "/training/chunk-width",
		name: m.training_chunk_name,
		about: m.training_chunk_about,
		open: m.training_chunk_open,
	},
};

const drills = trainingDrills.drills().flatMap(({ id }) => {
	const shown = copy[id];
	return shown ? [{ id, ...shown }] : [];
});

/** Undefined while the results load, so no row says there are none before it knows. */
let results = $state.raw<TrainingResult[]>();
let error = $state("");

const latest = $derived(
	new Map(
		drills.map(({ id }) => [id, results && buildTrend(results, id).rows[0]]),
	),
);

onMount(async () => {
	try {
		results = await library().trainingResults();
	} catch {
		error = m.library_error_storage();
	}
});
</script>

<svelte:head>
	<title>{m.nav_training()} - {m.site_name()}</title>
</svelte:head>

<div class="poster pt-s-6">
	<h1 class="headline poster-head">{m.app_training_title()}</h1>
	<div>
		<p class="lead max-w-[46ch]">{m.training_lead()}</p>
		{#if error}
			<p role="alert" class="label mt-s-2 text-red-ink">{error}</p>
		{/if}
	</div>

	{#each drills as drill (drill.id)}
		{@const last = latest.get(drill.id)}
		<h2 class="title poster-head mt-s-4">{drill.name()}</h2>
		<div class="rule-heavy pt-s-2 min-[861px]:mt-s-4" data-testid="hub-{drill.id}">
			<p class="label max-w-[52ch]">{drill.about()}</p>
			<div class="mt-s-2" data-testid="hub-latest">
				{#if last}
					<p class="caption text-ink-2">{m.training_latest()}, {dayLabel(last.date)}</p>
					<p class="figure">
						{formatNumber(last.wpm)}
						<span class="figure-unit">{m.benchmark_wpm_unit()}</span>
					</p>
					<p class="label">
						{m.training_latest_comprehension({ score: last.comprehension })}{#if last.chunkWidth}, {m.drill_words_per_flash({ count: last.chunkWidth })}{/if}
					</p>
				{:else if results}
					<p class="caption text-ink-2">{m.training_none()}</p>
				{/if}
			</div>
			<a class="segment open mt-s-3 border-2 border-ink" href={localizeHref(drill.href)}>
				{drill.open()}
			</a>
		</div>
	{/each}
</div>

<style>
	/* The latest speed: display type, a step under the result's numerals. */
	.figure {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: var(--spacing-s-1);
		margin: 0;
		font-size: clamp(3.5rem, 2.5rem + 3vw, 5.5rem);
		font-weight: 830;
		line-height: 1;
		letter-spacing: -0.04em;
		font-variation-settings: "wdth" 112;
	}

	.figure-unit {
		font-size: clamp(1.25rem, 1rem + 1vw, 1.75rem);
		font-weight: 650;
		letter-spacing: 0;
		font-variation-settings: "wdth" 100;
	}

	.open {
		display: inline-flex;
		align-items: center;
		text-decoration: none;
	}
</style>
