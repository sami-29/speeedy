<script lang="ts">
import { SOURCES } from "#lib/learn/sources.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { trackEvent } from "#lib/telemetry.ts";
import BenchmarkPractice from "#lib/training/course/BenchmarkPractice.svelte";
import CourseNotice from "#lib/training/course/CourseNotice.svelte";
import DrillPractice from "#lib/training/course/DrillPractice.svelte";
import { finishLesson } from "#lib/training/course/finish.ts";
import KeepSpeed from "#lib/training/course/KeepSpeed.svelte";
import { lessons } from "#lib/training/course/lessons.ts";
import { CoursePlan } from "#lib/training/course/plan.svelte.ts";
import ReaderPractice from "#lib/training/course/ReaderPractice.svelte";
import { page } from "$app/state";

const { lesson, plan } = $derived({
	lesson: lessons.find((row) => String(row.number) === page.params.lesson),
	plan: new CoursePlan(),
});
const next = $derived(
	lesson && lessons.find((row) => row.number === lesson.number + 1),
);
$effect(() => {
	if (lesson?.needsPlus || next?.needsPlus) void plan.check();
});
const title = $derived(
	lesson
		? m.lesson_title({ number: lesson.number, name: lesson.name() })
		: m.course_name(),
);
let finished = $state.raw<{
	visit: CoursePlan;
	scores: Record<string, number>;
}>();

// A Lesson that returns to this page carries the numbers it saved, and nothing else.
function returnedScores(state: object): Record<string, number> {
	const { skimWpm, readWpm } = state as Record<string, unknown>;
	return {
		...(typeof skimWpm === "number" && { skimWpm }),
		...(typeof readWpm === "number" && { readWpm }),
	};
}

async function finish(number: number, scores: Record<string, number>) {
	const visit = plan;
	await finishLesson(number, scores);
	finished = { visit, scores };
}
</script>

<svelte:head>
	<title>{title} - {m.site_name()}</title>
</svelte:head>

<div class="page-column pt-s-4 pb-s-5">
	{#if lesson?.content}
		{@const { number, content } = lesson}
		<h1 class="headline">{title}</h1>
		<p class="lead max-w-[52ch]">{lesson.goal()}</p>
		{#if !plan.allows(lesson)}
			<CourseNotice {plan} />
		{:else}
			<p class="max-w-[60ch]">{content.explanation()}</p>
			{#key number}
				<div class="rule-heavy pt-s-3">
					{#if content.practice.kind === "benchmark"}
						<BenchmarkPractice lesson={number} practice={content.practice}
							start={() => trackEvent("lesson_started", { lesson: number })}
							finish={(scores) => finish(number, scores)} />
					{:else if content.practice.kind === "reader"}
						<ReaderPractice lesson={number} practice={content.practice} />
					{:else}
						<DrillPractice drill={content.practice.kind}
							start={() => trackEvent("lesson_started", { lesson: number })}
							finish={(scores) => finish(number, scores)} />
					{/if}
				</div>
			{/key}
		{/if}
		<!-- What a finished Lesson saved shows at once, even when the plan can't be checked again. -->
		{@const returned = content.practice.kind === "reader" && "finishedLesson" in page.state && page.state.finishedLesson === number}
		{@const scores = finished?.visit === plan ? finished.scores : returned ? returnedScores(page.state) : undefined}
		{#if scores}
			<section class="rule-2 pt-s-3">
				<h2 class="title">{m.lesson_takeaway()}</h2>
				<p class="mt-s-2 max-w-[60ch]">{content.takeaway(scores)}</p>
				{#if scores.readWpm !== undefined}
					<KeepSpeed wpm={scores.readWpm} />
				{/if}
				<h3 class="label mt-s-3">{m.lesson_sources()}</h3>
				<div class="label flex flex-wrap gap-x-s-3">
					{#each content.sources as id (id)}
						{@const source = SOURCES[id]}
						<a class="inline-flex min-h-11 items-center underline" href="https://doi.org/{source.doi}">
							{source.short} ({source.year})
						</a>
					{/each}
				</div>
			</section>
			{#if next?.content && plan.allows(next)}
				<a class="button-primary justify-self-start" href={localizeHref(`/training/course/${next.number}`)}>
					{m.course_start({ number: next.number })}
				</a>
			{/if}
		{/if}
	{/if}
	<a class="label inline-flex min-h-11 items-center justify-self-start underline" href={localizeHref("/training/course")}>{m.course_back()}</a>
</div>
