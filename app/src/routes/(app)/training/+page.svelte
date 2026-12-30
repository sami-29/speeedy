<script lang="ts">
import { formatNumber } from "@speeedy/engine";
import { aiFeatures } from "#lib/ai/features.svelte.ts";
import { QUIZ_KIND } from "#lib/ai/quiz-after.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { lessons } from "#lib/training/course/lessons.ts";
import { CoursePlan } from "#lib/training/course/plan.svelte.ts";
import { dayLabel } from "#lib/training/date.ts";
import { trainingDrills } from "#lib/training/registry.ts";
import { trainingHistory } from "#lib/training/results.svelte.ts";
import TrendSection from "#lib/training/TrendSection.svelte";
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

const training = trainingHistory();
const results = $derived(training.results);
const next = $derived(
	lessons.find((row) => row.number === training.progress?.next),
);
const plan = new CoursePlan();
$effect(() => {
	if (next?.needsPlus) void plan.check();
});

// Quiz me's scores have a trend of their own, apart from the Drills. It shows once there is one,
// and stays for a reader whose Plus ended, but only while Quiz me's flag is on. It is the last
// section, so a flag that arrives late moves nothing above it.
const quizTrend = $derived(
	aiFeatures.quiz && results ? buildTrend(results, QUIZ_KIND) : undefined,
);

const latest = $derived(
	new Map(
		drills.map(({ id }) => [id, results && buildTrend(results, id).rows[0]]),
	),
);
</script>

<svelte:head>
	<title>{m.nav_training()} - {m.site_name()}</title>
</svelte:head>

<div class="page-column pt-s-4">
	<h1 class="headline">{m.app_training_title()}</h1>
	<div>
		<p class="lead max-w-[46ch]">{m.training_lead()}</p>
		{#if training.error}
			<p role="alert" class="label mt-s-2 text-red-ink">{training.error}</p>
		{/if}
	</div>

	<h2 class="title mt-s-3">{m.course_title()}</h2>
	<div class="rule-heavy pt-s-2" data-testid="hub-course">
		{#if training.progress && !(next?.needsPlus && plan.access === undefined)}
			<p class="label max-w-[52ch]">
				{#if !next}
					{m.course_complete()}
				{:else if next.needsPlus && plan.access === false}
					{m.course_plus()}
				{:else}
					{m.course_next({ number: next.number, name: next.name() })}
				{/if}
			</p>
		{/if}
		<a class="segment open mt-s-3 border-2 border-ink" href={localizeHref("/training/course")}>
			{m.course_open()}
		</a>
	</div>

	{#each drills as drill (drill.id)}
		{@const last = latest.get(drill.id)}
		<h2 class="title mt-s-3">{drill.name()}</h2>
		<div class="rule-heavy pt-s-2" data-testid="hub-{drill.id}">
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

	{#if quizTrend && quizTrend.count > 0}
		<h2 class="title mt-s-3">{m.training_quiz_name()}</h2>
		<div class="rule-heavy pt-s-2" data-testid="hub-quiz-me">
			<p class="label max-w-[52ch]">{m.training_quiz_about()}</p>
		</div>
		<TrendSection
			testid="quiz-me"
			trend={quizTrend}
			countText={(total) => m.training_quiz_count({ count: total })}
			chartLabel={(total, latest) => m.training_quiz_chart_label({ count: total, latest })}
			chartNote={m.training_quiz_chart_note()}
			note={m.training_quiz_note()}
		/>
	{/if}
</div>

<style>
	/* The latest speed: display type, a step under the result's numerals. */
	.figure {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: var(--spacing-s-1);
		margin: 0;
		font-size: var(--type-row-numeral);
		font-weight: 830;
		line-height: 1;
		letter-spacing: -0.04em;
		font-variation-settings: "wdth" 112;
	}

	.figure-unit {
		font-size: var(--type-lead);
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
