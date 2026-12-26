<script lang="ts">
import { formatNumber } from "@speeedy/engine";
import { onMount } from "svelte";
import { SOURCES } from "#lib/learn/sources.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import CourseNotice from "#lib/training/course/CourseNotice.svelte";
import { lessons } from "#lib/training/course/lessons.ts";
import { CoursePlan } from "#lib/training/course/plan.svelte.ts";
import { trainingHistory } from "#lib/training/results.svelte.ts";

const training = trainingHistory();
const plan = new CoursePlan();
onMount(() => {
	void plan.check();
});
</script>

<svelte:head>
	<title>{m.course_name()} - {m.site_name()}</title>
</svelte:head>

<div class="page-column pt-s-4 pb-s-5">
	<h1 class="headline">{m.course_title()}</h1>
	<p class="lead max-w-[52ch]">{m.course_lead()}</p>
	{#if training.error}
		<p role="alert" class="label text-red-ink">{training.error}</p>
	{/if}
	<ol class="rule-heavy border-b-(length:--rule-heavy) border-ink">
		{#each lessons as lesson (lesson.number)}
			{@const allowed = plan.allows(lesson)}
			{@const current = allowed && lesson.number === training.progress?.next}
			{@const scores = training.progress?.latest.get(lesson.number)?.scores}
			{@const href = localizeHref(`/training/course/${lesson.number}`)}
			<li class="lesson" aria-current={current ? "step" : undefined}>
				{#if lesson.number === 3}
					<div class="col-span-full" class:mb-s-2={plan.access === false || plan.access === null}><CourseNotice {plan} /></div>
				{/if}
				<span class="number" aria-hidden="true">{lesson.number}</span>
				<div>
					<h2 class={current ? "title" : "text-lg leading-snug font-bold"}
						aria-label={m.lesson_title({ number: lesson.number, name: lesson.name() })}>
						{lesson.name()}
					</h2>
					{#if !scores}
						<p class={current ? "mt-s-2 max-w-[52ch]" : "label mt-s-1 max-w-[52ch] text-ink-2"}>{lesson.goal()}</p>
					{/if}
					{#if current && lesson.content}
						<div class="mt-s-2 flex flex-wrap items-center gap-s-2">
							<a class="button-primary" {href}>{m.course_start({ number: lesson.number })}</a>
							<span class="caption text-ink-2">{m.course_time()}</span>
						</div>
					{/if}
				</div>
				{#if scores || (!current && allowed && lesson.content)}
					<div class="actions flex flex-wrap items-center gap-x-s-2">
						{#if scores}
							<span class="caption text-ink-2">
								<span aria-hidden="true">✓</span>
								{#if scores.wpm !== undefined && scores.comprehension !== undefined}
									<span class="sr-only">{m.course_done()}</span>
									{m.course_score({ wpm: formatNumber(scores.wpm), score: scores.comprehension })}
								{:else}
									{m.course_done()}
								{/if}
							</span>
						{/if}
						{#if allowed && lesson.content}
							<a class="label inline-flex min-h-11 items-center underline" {href}>
								{#if scores}
									{m.course_again()}<span class="sr-only"> {lesson.name()}</span>
								{:else}
									{m.course_start({ number: lesson.number })}
								{/if}
							</a>
						{/if}
					</div>
				{/if}
			</li>
		{/each}
	</ol>
	<section>
		<h2 class="label">{m.course_left_out()}</h2>
		<p class="mt-s-1 max-w-[60ch]">{m.course_evidence()}</p>
		<div class="label flex flex-wrap gap-x-s-3">
			<a class="inline-flex min-h-11 items-center underline" href="https://doi.org/{SOURCES.rayner2016.doi}">{m.course_review()}</a>
			<a class="inline-flex min-h-11 items-center underline" href="https://pubmed.ncbi.nlm.nih.gov/21169577/">{m.course_span()}</a>
		</div>
	</section>
</div>

<style>
	.lesson {
		display: grid;
		grid-template-columns: 2.25rem minmax(0, 1fr);
		align-items: baseline;
		column-gap: var(--spacing-s-2);
		padding-block: var(--spacing-s-2);
	}

	.lesson + .lesson {
		border-top: 2px solid var(--color-ink);
	}

	.actions {
		grid-column: 2;
	}

	@media (min-width: 44rem) {
		.lesson {
			grid-template-columns: 3.25rem minmax(0, 1fr) auto;
		}
		.actions {
			grid-column: 3;
		}
	}

	.number {
		font-size: 1.25rem;
		line-height: 1;
		font-weight: 820;
		text-align: center;
		color: var(--color-ink-3);
	}

	[aria-current] {
		padding-block: calc(2 * var(--spacing-s-2)) var(--spacing-s-3);
	}

	[aria-current] .number {
		position: relative;
		font-size: 1.75rem;
		color: var(--color-red);
	}

	[aria-current] .number::before,
	[aria-current] .number::after {
		content: "";
		position: absolute;
		left: calc(50% - 1px);
		width: 2px;
		height: 10px;
		background: currentColor;
	}

	[aria-current] .number::before { top: -15px; }
	[aria-current] .number::after { bottom: -15px; }
</style>
