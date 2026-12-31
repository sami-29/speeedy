<script lang="ts">
import { createTimerClock } from "@speeedy/engine";
import { onMount, tick, untrack } from "svelte";
import { deviceStorage } from "#lib/device-storage.ts";
import { library } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { createCountdown } from "#lib/reader/countdown.ts";
import NumberRow from "#lib/reader/NumberRow.svelte";
import { pauseWhenHidden } from "#lib/reader/pacer/hidden.ts";
import { loadReaderSettings } from "#lib/reader/prefs.ts";
import RsvpView from "#lib/reader/RsvpView.svelte";
import { DEFAULT_READER_SETTINGS } from "#lib/reader/settings.ts";
import { applyTint } from "#lib/reader/tint/apply.ts";
import { keepScreenOn } from "#lib/screen-on.ts";
import "#lib/reader/tint/tint.css";
import { WPM_MAX, WPM_MIN, WPM_STEP } from "#lib/reader/wpm.ts";
import { createDrill, type DrillResult } from "./drills/controller.ts";
import type { DrillKind } from "./drills/pacing.ts";
import { DRILL_PASSAGES, type Passage } from "./drills/passages.ts";
import {
	CHUNK_WIDTH_RANGE,
	DEFAULT_TRAINING_SETTINGS,
	loadTrainingSettings,
	saveTrainingSettings,
	type TrainingSettings,
} from "./drills/settings.ts";
import Quiz from "./Quiz.svelte";
import ResultFigures from "./ResultFigures.svelte";
import TrendSection from "./TrendSection.svelte";
import { buildTrend, saveDrillResult, type Trend } from "./trend.ts";

// The page of a paced drill: its settings, the passage on the RSVP stage, the questions, the
// result and the drill's trend. The passage is not on the page until the reader presses Start.
let {
	drill,
	practice,
}: {
	drill: DrillKind;
	practice?: {
		settings: TrainingSettings;
		passages: readonly Passage[];
		start: () => void;
		finish: (result: DrillResult, passage: string) => Promise<void>;
	};
} = $props();

// A page shows one drill for as long as it is mounted.
// svelte-ignore state_referenced_locally
const kind = drill;
const chunks = kind === "chunk-width";
const title = chunks ? m.training_chunk_name() : m.training_sprints_name();
const lead = chunks ? m.drill_chunk_lead() : m.drill_sprints_lead();

const clock = createTimerClock();
const runner = createDrill({
	drill: kind,
	passages: untrack(() => practice?.passages ?? DRILL_PASSAGES),
	clock,
	random: Math.random,
	onChange: () => {
		leaveRun();
		void advance();
	},
});

let snap = $state.raw(runner.state());
let run = $state.raw<ReturnType<typeof runner.run>>(null);
let playing = $state(false);
/** The number on show while the start countdown runs, or null. */
let count = $state<number | null>(null);
/** Whether this run began with a count, so the view waits for it. */
let countedIn = $state(false);
let settings = $state.raw<TrainingSettings>(DEFAULT_TRAINING_SETTINGS);
// The reader's own look and start countdown. Pacing stays the drill's.
let reader = $state.raw(DEFAULT_READER_SETTINGS);
let ready = $state(false);
let trend = $state.raw<Trend>();
let saved = $state(false);
let error = $state("");
let heading = $state<HTMLElement>();
let startButton = $state<HTMLButtonElement>();
let toggle = $state<HTMLButtonElement>();
let stops: (() => void)[] = [];

const countdown = createCountdown({
	oncount: (next) => {
		count = next;
	},
	ondone: () => run?.engine.play(),
});

async function loadTrend() {
	try {
		trend = buildTrend(await library().trainingResults(), kind);
	} catch {
		trend = undefined;
	}
}

onMount(() => {
	settings = practice?.settings ?? loadTrainingSettings(deviceStorage());
	reader = loadReaderSettings(deviceStorage());
	ready = true;
	if (!practice) void loadTrend();
	return () => {
		leaveRun();
		runner.stop();
	};
});

// The reader's colour tint, drawn by tint.css from marks on the root, as in the reader.
$effect(() => applyTint(document.documentElement, reader));

// The header dims while the words run, as it does in the reader (app.css).
$effect(() => {
	if (!playing) return;
	const root = document.documentElement;
	root.dataset.reading = "playing";
	return () => {
		delete root.dataset.reading;
	};
});

function change(patch: Partial<TrainingSettings>) {
	settings = { ...settings, ...patch };
	if (!practice) saveTrainingSettings(deviceStorage(), settings);
}

/** Moves keyboard and screen-reader focus to the new step. */
async function advance() {
	snap = runner.state();
	await tick();
	if (snap.phase === "intro") startButton?.focus();
	else if (snap.phase === "playing") toggle?.focus();
	else heading?.focus();
	if (practice) {
		const target = snap.phase === "playing" ? toggle : (heading ?? startButton);
		target?.scrollIntoView({
			block: snap.phase === "playing" ? "end" : "start",
		});
	} else window.scrollTo({ top: 0 });
}

/**
 * Drops the run's listeners and count. The controller owns the Engine. `run` stays: the view
 * still reads it while it is being taken off the page, and `snap` decides what is shown.
 */
function leaveRun() {
	countdown.cancel();
	for (const stop of stops) stop();
	stops = [];
	playing = false;
}

function start() {
	saved = false;
	error = "";
	runner.start(settings);
	const open = runner.run();
	if (!open) return;
	practice?.start();
	const { engine } = open;
	stops = [
		engine.on("play", () => {
			playing = true;
		}),
		engine.on("pause", () => {
			playing = false;
		}),
		// The screen stays on while the passage plays.
		keepScreenOn(engine),
		// A hidden tab stops the count as well as the words.
		pauseWhenHidden(
			{
				pause: () => {
					countdown.cancel();
					engine.pause();
				},
			},
			{ document },
		),
	];
	countedIn = reader.countdown;
	run = open;
	if (countedIn) countdown.start();
	void advance();
}

function togglePlay() {
	if (!run) return;
	if (run.engine.playing) run.engine.pause();
	else if (countdown.running) countdown.cancel();
	else run.engine.play();
}

function stop() {
	leaveRun();
	runner.stop();
	void advance();
}

function choose(question: number, option: number) {
	runner.answer(question, option);
	snap = runner.state();
}

async function submit() {
	const result = runner.submit();
	if (!result) return;
	void advance();
	try {
		await saveDrillResult(library(), result);
		if (practice && snap.passage)
			await practice.finish(result, snap.passage.id);
		saved = true;
		if (!practice) await loadTrend();
	} catch {
		error = m.library_error_storage();
	}
}

function again() {
	runner.again();
	void advance();
}
</script>

<div data-testid="drill" data-phase={snap.phase} data-ready={ready}>
	{#if snap.phase === "playing" && run && snap.passage}
		<div class={practice ? "" : "page-column pt-s-4"}>
			{#if !practice}<h1 class="headline">{title}</h1>{/if}
			<div>
				<h2 class="sr-only">{m.drill_running_title()}</h2>
				<p class="caption text-ink-2" data-testid="drill-passage">
					{m.benchmark_reading_label({ title: snap.passage.title, words: snap.passage.words })}
				</p>
			</div>
		</div>
		<RsvpView
			engine={run.engine}
			doc={run.doc}
			{clock}
			autoplay={!countedIn}
			{count}
			aids={reader}
		/>
		<div class={practice ? "pt-s-3" : "page-column pt-s-3"}>
			<div class="flex flex-wrap items-center gap-s-2">
				<button
					type="button"
					class="button-primary"
					data-testid="drill-pause"
					bind:this={toggle}
					onclick={togglePlay}
				>
					{playing ? m.reader_pause() : count !== null ? m.reader_countdown_cancel() : m.reader_play()}
				</button>
				<button type="button" class="segment border-2 border-ink" data-testid="drill-stop" onclick={stop}>
					{m.drill_stop()}
				</button>
			</div>
		</div>
	{:else}
		<div class={practice ? "" : "page-column pt-s-4"}>
			{#if !practice}<h1 class="headline">{title}</h1>{/if}
			<div>
				{#if snap.phase === "intro"}
					{#if practice}
						<p class="label">{m.lesson_drill_speed({wpm: practice.settings.wpm})}</p>
					{:else}
						<p class="lead max-w-[46ch]">{lead}</p>
						<fieldset class="rule-heavy mt-s-3 max-w-[32rem]" disabled={!ready}>
							<legend class="sr-only">{m.reader_settings_open()}</legend>
							<NumberRow
								id="drill-wpm-field"
								label={m.drill_speed()}
								unit={m.reader_wpm_unit()}
								value={settings.wpm}
								range={{ min: WPM_MIN, max: WPM_MAX, step: WPM_STEP, decimals: 0 }}
								onchange={(wpm) => change({ wpm })}
							/>
							{#if chunks}
								<NumberRow
									id="drill-width-field"
									label={m.reader_chunk_label()}
									value={settings.chunkWidth}
									range={CHUNK_WIDTH_RANGE}
									onchange={(chunkWidth) => change({ chunkWidth })}
								/>
							{/if}
							<label class="ramp label">
								<input
									type="checkbox"
									checked={settings.ramp}
									aria-describedby="drill-ramp-note"
									onchange={(event) => change({ ramp: event.currentTarget.checked })}
								/>
								{m.drill_ramp()}
							</label>
							<p id="drill-ramp-note" class="caption text-ink-2">{m.drill_ramp_note()}</p>
						</fieldset>
					{/if}
					<div class="mt-s-3 grid justify-items-start gap-s-1">
						<button
							type="button"
							class="button-primary"
							data-testid="drill-start"
							disabled={!ready}
							bind:this={startButton}
							onclick={start}
						>
							{m.drill_start()}
						</button>
						<p class="caption text-ink-2">{m.drill_start_note()}</p>
					</div>
				{:else if snap.phase === "quiz"}
					<h2 class="title" tabindex="-1" bind:this={heading}>{m.benchmark_quiz_title()}</h2>
					<Quiz
						testid="drill"
						questions={snap.questions}
						answers={snap.answers}
						onchoose={choose}
						onsubmit={() => void submit()}
					/>
				{:else if snap.result}
					<h2 class="title" tabindex="-1" bind:this={heading}>{m.benchmark_result_title()}</h2>
					<ResultFigures
						testid="drill"
						wpm={snap.result.wpm}
						comprehension={snap.result.comprehension}
						correct={snap.result.correct}
						questions={snap.result.questions}
					/>
					<p class="lead mt-s-3 max-w-[52ch]" data-testid="drill-detail">
						{m.drill_detail_set({ wpm: snap.result.setWpm })}
						{#if snap.result.sprintWpm}{m.drill_detail_sprints({ wpm: snap.result.sprintWpm })}{/if}
						{#if snap.result.chunkWidth}{m.drill_words_per_flash({ count: snap.result.chunkWidth })}.{/if}
						{#if snap.result.ramp}{m.drill_detail_ramp()}{/if}
					</p>
					<p class="caption mt-s-2 max-w-[52ch] text-ink-2">{m.drill_result_note()}</p>
					{#if error}
						<p role="alert" class="label mt-s-2 text-red-ink">{error}</p>
					{:else if saved}
						<p class="caption mt-s-2 text-ink-2" data-testid="drill-saved">{m.benchmark_saved()}</p>
					{/if}
					{#if !practice}
						<div class="mt-s-3">
							<button type="button" class="button-primary" data-testid="drill-again" onclick={again}>
								{m.drill_again()}
							</button>
						</div>
					{/if}
				{/if}

				{#if !practice && snap.phase !== "quiz"}
					<TrendSection
						testid="drill"
						{trend}
						{chunks}
						countText={(total) => m.drill_results_count({ count: total })}
						chartLabel={(total, latest) => m.drill_results_label({ count: total, latest })}
						chartNote={m.drill_results_chart_note()}
					/>
					<p class="label mt-s-3">
						<a class="inline-flex min-h-11 items-center underline" href={localizeHref("/training")}>
							{m.training_back()}
						</a>
					</p>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.ramp {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-height: 52px;
		cursor: pointer;
	}

	h2:focus {
		outline: none;
	}
</style>
