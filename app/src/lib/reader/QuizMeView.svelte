<script lang="ts">
import {
	type AiUsage,
	type Position,
	type QuizAnswer,
	readFeature,
} from "@speeedy/contracts";
import { onDestroy, onMount, tick } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { visitContext } from "#lib/visit.ts";
import {
	type Allowance,
	type Failure,
	makeQuiz,
	readAiUsage,
	resetDate,
	usageBlocks,
} from "../ai/client.ts";
import { type Line, type LineId, lineFor } from "../ai/error-lines.ts";
import {
	evidencePosition,
	quizLanguage,
	quizPassage,
} from "../ai/passage-text.ts";
import { loadAiConsent, saveAiConsent } from "../ai/prefs.ts";
import { deviceStorage } from "../device-storage.ts";
import Quiz from "../training/Quiz.svelte";
import type { Passage } from "./passage.ts";

let {
	passage,
	language,
	finished,
	onjump,
	oncontinue,
	onagain,
}: {
	/** The text just read: the same one the other ways use. */
	passage: Passage;
	/** BCP 47 tag of the text. */
	language: string;
	/** Whether the reader reached the end: there is nothing left to keep reading. */
	finished: boolean;
	/** "Go to this sentence": the reader leaves the panel at that place. */
	onjump: (at: Position) => void;
	oncontinue: () => void;
	onagain: () => void;
} = $props();

/** The refusal each reason the counter blocks Quiz me is worded as. */
const STOPPED_BY = {
	off: "ai_unavailable",
	paused: "ai_budget_paused",
	limit: "ai_limit_reached",
	no_plan: "plus_required",
} as const satisfies Record<Exclude<Allowance, "open">, Failure>;

type Stage =
	| "plan"
	| "free"
	| "stopped"
	| "ready"
	| "making"
	| "quiz"
	| "results";

let stage = $state<Stage>("plan");
let usage = $state.raw<AiUsage>();
/** The one line shown when something stops Quiz me, and what its Try again does. */
let stopped = $state.raw<{ line: Line; again: "begin" | "make" }>();
let consent = $state(loadAiConsent(deviceStorage()));
let declined = $state(false);
let cancelled = $state(false);
let quiz = $state.raw<QuizAnswer>();
let places = $state.raw<(Position | undefined)[]>([]);
let answers = $state<(number | null)[]>([]);

let root = $state<HTMLElement>();
let cancelButton = $state<HTMLButtonElement>();
let makeButton = $state<HTMLButtonElement>();
let noticeHeading = $state<HTMLHeadingElement>();
let quizHeading = $state<HTMLHeadingElement>();
let resultsHeading = $state<HTMLHeadingElement>();

// A request is only listened to while its number is the latest: cancelling, closing the panel
// and asking again each move it on, so a late answer is dropped and never shown.
let attempt = 0;
let controller: AbortController | undefined;
const surface = visitContext().surface;
const tag = $derived(
	passage.blocks.length > 0 ? quizLanguage(language) : undefined,
);
const asking = $derived(!consent && !declined);

/** Whether the keyboard is in this view: only then does a replaced button hand its focus on. */
const holdsFocus = () => root?.contains(document.activeElement) ?? false;

async function moveFocus(held: boolean, target: () => HTMLElement | undefined) {
	await tick();
	if (held) target()?.focus();
}

/** Whether a quiz is being made, answered or marked: the panel's first step is behind us. */
export function started() {
	return stage === "making" || stage === "quiz" || stage === "results";
}

/** Whether the reader has begun answering, so a stray Play key can't throw it away. */
export function hasAnswer() {
	return stage === "quiz" && answers.some((each) => each !== null);
}

function stop(failure: Failure, again: "begin" | "make") {
	stopped = { line: lineFor(failure), again };
	stage = "stopped";
}

async function begin() {
	const mine = ++attempt;
	controller?.abort();
	controller = new AbortController();
	const { signal } = controller;
	const held = holdsFocus();
	stopped = undefined;
	stage = "plan";
	const plus = await readFeature(fetch, "aiReading");
	if (mine !== attempt) return;
	if (plus === null) return stop("offline", "begin");
	if (plus === false) {
		stage = "free";
		return;
	}
	const read = await readAiUsage(fetch, signal);
	if (mine !== attempt) return;
	if (!read.ok) {
		if (read.error !== "cancelled") stop(read.error, "begin");
		return;
	}
	usage = read.value;
	const blocked = usageBlocks(read.value);
	if (blocked === "open") {
		stage = "ready";
		await moveFocus(held, () => (asking ? noticeHeading : makeButton));
		return;
	}
	stop(STOPPED_BY[blocked], "begin");
}

async function refreshUsage() {
	const mine = attempt;
	const read = await readAiUsage(fetch);
	if (mine === attempt && read.ok) usage = read.value;
}

async function make() {
	const sent = quizPassage(passage.blocks);
	if (!sent || !tag) return stop("unknown", "make");
	const mine = ++attempt;
	controller?.abort();
	controller = new AbortController();
	const held = holdsFocus();
	cancelled = false;
	stopped = undefined;
	stage = "making";
	await moveFocus(held, () => cancelButton);
	const result = await makeQuiz(
		{ passage: sent.text, language: tag },
		fetch,
		controller.signal,
	);
	if (mine !== attempt) return;
	if (!result.ok) {
		if (result.error === "cancelled") return;
		if (result.error === "ai_limit_reached") await refreshUsage();
		if (mine !== attempt) return;
		return stop(result.error, "make");
	}
	const heldNow = holdsFocus();
	quiz = result.value;
	usage = result.value.usage;
	places = result.value.questions.map((each) =>
		evidencePosition(sent, each.evidence),
	);
	answers = result.value.questions.map(() => null);
	stage = "quiz";
	await moveFocus(heldNow, () => quizHeading);
}

async function cancel() {
	attempt++;
	controller?.abort();
	cancelled = true;
	stage = "ready";
	await moveFocus(true, () => makeButton);
	void refreshUsage();
}

function allow() {
	consent = true;
	saveAiConsent(deviceStorage(), true);
	void make();
}

async function decline() {
	declined = true;
	await moveFocus(true, () => makeButton);
}

async function start() {
	if (consent) return make();
	declined = false;
	await moveFocus(true, () => noticeHeading);
}

async function score() {
	stage = "results";
	await moveFocus(true, () => resultsHeading);
}

onMount(() => {
	void begin();
});

onDestroy(() => {
	attempt++;
	controller?.abort();
});

const right = $derived(
	quiz
		? quiz.questions.filter((each, i) => answers[i] === each.answer).length
		: 0,
);
const date = $derived(usage ? resetDate(usage.resetsAt) : undefined);
/** The questions in the Drills' own form. */
const asked = $derived(
	(quiz?.questions ?? []).map((each) => ({
		q: each.q,
		options: [...each.options],
		correct: each.answer,
	})),
);

const TEXTS: Record<LineId, () => string> = {
	offline: m.quiz_line_offline,
	signed_out: m.quiz_line_signed_out,
	plus_required: m.quiz_line_plus_required,
	unavailable: m.quiz_line_unavailable,
	request_refused: m.quiz_line_request_refused,
	too_long: m.quiz_line_too_long,
	language: m.quiz_line_language,
	limit: () =>
		date
			? m.quiz_line_limit({ limit: usage?.limit ?? 0, date })
			: m.quiz_line_limit_undated({ limit: usage?.limit ?? 0 }),
	in_flight: m.quiz_line_in_flight,
	rate_limited: m.quiz_line_rate_limited,
	paused: m.quiz_line_paused,
	failed: m.quiz_line_failed,
	timeout: m.quiz_line_timeout,
	unknown: m.quiz_line_unknown,
};
</script>

{#snippet counter(dated: boolean)}
	{#if usage && usage.limit > 0}
		<p class="caption text-ink-2" data-testid="quiz-usage">
			{dated && date
				? m.quiz_usage_reset({ used: usage.used, limit: usage.limit, date })
				: m.quiz_usage({ used: usage.used, limit: usage.limit })}
		</p>
	{/if}
{/snippet}

<div class="quiz" bind:this={root} data-testid="quiz-me">
	{#if stage === "plan"}
		<p role="status" class="label text-ink-2" data-testid="quiz-checking">{m.quiz_checking()}</p>
	{:else if stage === "free"}
		<div class="free" data-testid="quiz-free">
			<p class="tag caption">{m.quiz_plus_tag()}</p>
			<p class="lead">{m.quiz_lead()}</p>
			<p class="label">{m.quiz_free_ways()}</p>
			{#if surface === "twa"}
				<p class="label">{m.plus_web_only()}</p>
			{:else}
				<a class="text-button" href={localizeHref("/plus")}>{m.support_plus_link()}</a>
			{/if}
		</div>
	{:else if stage === "stopped" && stopped}
		<div class="stopped" data-testid="quiz-stopped">
			<p role="status" class="lead">{TEXTS[stopped.line.id]()}</p>
			{#if stopped.line.link === "account"}
				<a class="text-button" href={localizeHref("/account")}>{m.quiz_account_link()}</a>
			{/if}
			{@render counter(false)}
			{#if stopped.line.retry}
				<div class="actions">
					<button type="button" class="segment border-2 border-ink" onclick={() => (stopped?.again === "make" ? make() : begin())}>{m.theme_retry()}</button>
				</div>
			{/if}
		</div>
	{:else if stage === "ready"}
		<p class="lead">{m.quiz_lead()}</p>
		{#if asking}
			<section class="notice" aria-labelledby="quiz-notice-title" data-testid="quiz-notice">
				<h3 id="quiz-notice-title" class="title" tabindex="-1" bind:this={noticeHeading}>{m.quiz_notice_title()}</h3>
				<p class="label">{m.quiz_notice_what()}</p>
				<div class="actions">
					<button type="button" class="button-primary" onclick={allow}>{m.quiz_notice_allow()}</button>
					<button type="button" class="segment border-2 border-ink" onclick={decline}>{m.quiz_notice_decline()}</button>
				</div>
			</section>
		{:else}
			<div class="actions">
				<button type="button" class="button-primary" bind:this={makeButton} onclick={start}>{m.quiz_make()}</button>
			</div>
		{/if}
		{@render counter(true)}
		<p role="status" class="caption text-ink-2" data-testid="quiz-note">
			{#if declined && !consent}{m.quiz_declined()}{:else if cancelled}{m.quiz_cancelled()}{/if}
		</p>
		<p class="caption text-ink-2">{m.quiz_can_be_wrong()}</p>
	{:else if stage === "making"}
		<p role="status" class="lead" data-testid="quiz-making">{m.quiz_making()}</p>
		<div class="actions">
			<button type="button" class="segment border-2 border-ink" bind:this={cancelButton} onclick={cancel}>{m.quiz_cancel()}</button>
		</div>
	{:else if stage === "quiz" && quiz}
		<h3 class="title" tabindex="-1" bind:this={quizHeading}>{m.quiz_title()}</h3>
		<p role="status" class="caption text-ink-2">{m.quiz_ready({ count: quiz.questions.length })}</p>
		<div lang={tag} dir="auto">
			<Quiz
				testid="quiz"
				questions={asked}
				{answers}
				onchoose={(question, option) => { answers[question] = option; }}
				onsubmit={score}
			/>
		</div>
		<p class="caption text-ink-2">{m.quiz_can_be_wrong()}</p>
	{:else if stage === "results" && quiz}
		<h3 class="title" tabindex="-1" bind:this={resultsHeading}>{m.quiz_results_title()}</h3>
		<p class="score" data-testid="quiz-score">{m.quiz_score({ right, total: quiz.questions.length })}</p>
		{@render counter(true)}
		<ol class="results" lang={tag}>
			{#each quiz.questions as question, i (i)}
				{@const chosen = answers[i]}
				{@const correct = chosen === question.answer}
				{@const at = places[i]}
				<li data-testid="quiz-result">
					<p class="label"><span class="text-ink-2">{i + 1}.</span> <bdi>{question.q}</bdi></p>
					<p class="verdict">
						<strong>{correct ? m.quiz_right() : m.quiz_wrong()}.</strong>
						{#if !correct && chosen !== null && chosen !== undefined}
							{m.quiz_your_answer()} <bdi>{question.options[chosen]}</bdi>
						{/if}
					</p>
					<p>{m.quiz_the_answer()} <strong><bdi>{question.options[question.answer]}</bdi></strong></p>
					<p class="caption text-ink-2">{m.quiz_proof()}</p>
					<blockquote dir="auto" data-testid="quiz-proof">{question.evidence}</blockquote>
					{#if at}
						<button type="button" class="text-button" onclick={() => onjump(at)}>{m.quiz_jump()}</button>
					{/if}
				</li>
			{/each}
		</ol>
		<p class="caption text-ink-2">{m.quiz_can_be_wrong()}</p>
		<div class="actions">
			{#if !finished}
				<button type="button" class="button-primary" onclick={oncontinue}>{m.check_keep_reading()}</button>
			{/if}
			<button
				type="button"
				class={finished ? "button-primary" : "segment border-2 border-ink again"}
				onclick={onagain}>{m.check_read_again()}</button>
		</div>
	{/if}
</div>

<style>
	.quiz,
	.free,
	.stopped,
	.notice {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		justify-items: start;
		gap: var(--spacing-s-2);
	}

	.quiz {
		justify-items: stretch;
		gap: var(--spacing-s-3);
	}

	.quiz p,
	.quiz h3 {
		margin: 0;
	}

	.quiz > p,
	.free > p,
	.stopped > p,
	.notice > p {
		max-width: 52ch;
	}

	/* The Plus label: a small ruled word, ink on the ground, never a colour of its own. */
	.tag {
		padding: 0 var(--spacing-s-1);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		font-weight: 800;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.notice {
		padding-block: var(--spacing-s-2);
		border-block: 2px solid var(--color-ink);
	}

	h3:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-2);
	}

	.again {
		min-height: 52px;
		padding-inline: var(--spacing-s-3);
		font-size: 1.125rem;
	}

	[role="status"]:empty {
		display: none;
	}

	.score {
		font-size: 1.5rem;
		font-weight: 800;
		font-feature-settings: "tnum";
	}

	.results {
		display: grid;
		gap: var(--spacing-s-4);
		margin: 0;
		padding: 0;
		list-style: none;
		max-width: 52ch;
	}

	.results li {
		display: grid;
		justify-items: start;
		gap: var(--spacing-s-1);
		overflow-wrap: anywhere;
	}

	.results li + li {
		padding-top: var(--spacing-s-3);
		border-top: 2px solid var(--color-rule);
	}

	blockquote {
		margin: 0;
		padding-inline-start: var(--spacing-s-2);
		border-inline-start: 3px solid var(--color-ink);
		font-size: 1.125rem;
		line-height: 1.6;
		overflow-wrap: anywhere;
	}

	button:focus-visible,
	a:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}
</style>
