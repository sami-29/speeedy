<script lang="ts">
import { onMount, tick, untrack } from "svelte";
import { library } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import {
	type BenchmarkResult,
	createBenchmark,
} from "./benchmark/controller.ts";
import { BENCHMARK_PASSAGES } from "./benchmark/passages.ts";
import {
	type BenchmarkTrend,
	buildBenchmarkTrend,
	saveBenchmarkResult,
} from "./benchmark/results.ts";
import { rangeStanding } from "./benchmark/score.ts";
import Quiz from "./Quiz.svelte";
import ResultFigures from "./ResultFigures.svelte";
import TrendSection from "./TrendSection.svelte";

let {
	practice,
}: {
	practice?: {
		passages: readonly number[];
		start: () => void;
		finish: (result: BenchmarkResult, passage: number) => Promise<void>;
	};
} = $props();

// The Benchmark drill: a timed passage, then ten questions, then the speed and the score. It
// prerenders as its intro and turns into the test once the page has hydrated. The passage
// is not in the page until the reader presses Start.
const bench = createBenchmark({
	passages: untrack(
		() =>
			practice?.passages.map((i) => BENCHMARK_PASSAGES[i]) ??
			BENCHMARK_PASSAGES,
	),
	now: () => performance.now(),
	random: Math.random,
});

let snap = $state.raw(bench.state());
let ready = $state(false);
let trend = $state.raw<BenchmarkTrend>();
let saved = $state(false);
let error = $state("");
let heading = $state<HTMLElement>();

const reading = $derived(snap.phase === "reading");
const standing = $derived(
	snap.result ? rangeStanding(snap.result.wpm) : "within",
);

async function loadTrend() {
	try {
		trend = buildBenchmarkTrend(await library().trainingResults());
	} catch {
		trend = undefined;
	}
}

onMount(() => {
	ready = true;
	if (!practice) void loadTrend();
});

/** Moves keyboard and screen-reader focus to the new step's heading. */
async function advance() {
	snap = bench.state();
	await tick();
	heading?.focus();
	if (typeof window !== "undefined") window.scrollTo({ top: 0 });
}

function start() {
	saved = false;
	error = "";
	bench.start();
	practice?.start();
	void advance();
}

function done() {
	bench.finishReading();
	void advance();
}

function choose(question: number, option: number) {
	bench.answer(question, option);
	snap = bench.state();
}

async function submit() {
	const result = bench.submit();
	if (!result) return;
	void advance();
	try {
		await saveBenchmarkResult(library(), result);
		if (practice) {
			const passage = BENCHMARK_PASSAGES.findIndex(
				(each) => each.id === snap.passage?.id,
			);
			await practice.finish(result, passage);
		}
		saved = true;
		if (!practice) await loadTrend();
	} catch {
		error = m.library_error_storage();
	}
}

function again() {
	bench.again();
	void advance();
}
</script>

<div class="benchmark" data-testid="benchmark" data-phase={snap.phase} data-ready={ready}>
	{#if snap.phase === "intro"}
		<ul class="facts label" data-testid="benchmark-facts">
			<li>{m.benchmark_fact_length()}</li>
			<li>{m.benchmark_fact_pace()}</li>
			<li>{m.benchmark_fact_questions()}</li>
		</ul>
		<div class="mt-s-3 grid justify-items-start gap-s-1">
			<button
				type="button"
				class="button-primary"
				data-testid="benchmark-start"
				disabled={!ready}
				onclick={start}
			>
				{m.benchmark_start()}
			</button>
			<p class="caption text-ink-2">{m.benchmark_start_note()}</p>
		</div>
	{:else if reading && snap.passage}
		<h2 class="title" tabindex="-1" bind:this={heading}>{m.benchmark_reading_title()}</h2>
		<p class="caption mt-s-1 text-ink-2">
			{m.benchmark_reading_label({ title: snap.passage.title, words: snap.passage.words })}
		</p>
		<div class="passage mt-s-3" data-testid="benchmark-passage">
			{#each snap.passage.paragraphs as paragraph (paragraph)}
				<p>{paragraph}</p>
			{/each}
		</div>
		<div class="done-bar">
			<button type="button" class="button-primary" data-testid="benchmark-done" onclick={done}>
				{m.benchmark_done()}
			</button>
			<p class="caption text-ink-2">{m.benchmark_done_note()}</p>
		</div>
	{:else if snap.phase === "quiz"}
		<h2 class="title" tabindex="-1" bind:this={heading}>{m.benchmark_quiz_title()}</h2>
		<Quiz
			testid="benchmark"
			questions={snap.questions}
			answers={snap.answers}
			onchoose={choose}
			onsubmit={() => void submit()}
		/>
	{:else if snap.result}
		<h2 class="title" tabindex="-1" bind:this={heading}>{m.benchmark_result_title()}</h2>
		<ResultFigures
			testid="benchmark"
			wpm={snap.result.wpm}
			comprehension={snap.result.comprehension}
			correct={snap.result.correct}
			questions={snap.result.questions}
		/>
		<p class="lead mt-s-3 max-w-[52ch]" data-testid="benchmark-standing">
			{standing === "below"
				? m.benchmark_standing_below()
				: standing === "above"
					? m.benchmark_standing_above()
					: m.benchmark_standing_within()}
		</p>
		<p class="caption mt-s-2 max-w-[52ch] text-ink-2">{m.benchmark_result_note()}</p>
		{#if error}
			<p role="alert" class="label mt-s-2 text-red-ink">{error}</p>
		{:else if saved}
			<p class="caption mt-s-2 text-ink-2" data-testid="benchmark-saved">{m.benchmark_saved()}</p>
		{/if}
		{#if !practice}
			<div class="mt-s-3 flex flex-wrap items-center gap-s-2">
				<button type="button" class="button-primary" data-testid="benchmark-again" onclick={again}>
					{m.benchmark_again()}
				</button>
				<a class="underline" href={localizeHref("/reader")}>{m.benchmark_read_now()}</a>
			</div>
		{/if}
	{/if}

	{#if !practice && (snap.phase === "intro" || snap.phase === "results")}
		<TrendSection
			testid="benchmark"
			{trend}
			countText={(count) => m.benchmark_results_count({ count })}
			chartLabel={(count, latest) => m.benchmark_results_label({ count, latest })}
			chartNote={m.benchmark_results_chart_note()}
		/>
	{/if}
</div>

<style>
	.facts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--spacing-s-1) var(--spacing-s-3);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	/* The passage is set for reading: a measure of about 60 characters, open leading. */
	.passage {
		max-width: 60ch;
		font-size: 1.25rem;
		line-height: 1.7;
	}

	.passage p + p {
		margin-top: var(--spacing-s-2);
	}

	/* Done stays in reach at the foot of the screen while the passage scrolls. */
	.done-bar {
		position: sticky;
		bottom: 0;
		display: grid;
		justify-items: start;
		gap: var(--spacing-s-1);
		margin-top: var(--spacing-s-4);
		padding-block: var(--spacing-s-2);
		background: var(--color-paper);
		border-top: 2px solid var(--color-ink);
	}

	h2:focus {
		outline: none;
	}
</style>
