<script lang="ts">
import {
	type AiUsage,
	BAD_QUESTION_REASONS,
	type BadQuestionReason,
	type Document,
	type Position,
	type QuizQuestion,
	readFeature,
} from "@speeedy/contracts";
import { localDate } from "@speeedy/engine";
import { onDestroy, onMount, tick } from "svelte";
import { library } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { trackEvent } from "#lib/telemetry.ts";
import { dayLabel } from "#lib/training/date.ts";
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
import { aiCache } from "../ai/instance.ts";
import {
	evidencePosition,
	leadOf,
	placeStillHolds,
	quizLanguage,
	quizPassage,
} from "../ai/passage-text.ts";
import { loadAiConsent, saveAiConsent } from "../ai/prefs.ts";
import {
	countScore,
	passageWpm,
	quizResult,
	scoreBand,
	suggestSpeed,
} from "../ai/quiz-after.ts";
import {
	listQuizzes,
	recordAttempt,
	type SavedQuiz,
	saveQuiz,
} from "../ai/saved-quizzes.ts";
import { deviceStorage } from "../device-storage.ts";
import Quiz from "../training/Quiz.svelte";
import type { Passage } from "./passage.ts";

let {
	passage,
	doc,
	contentHash,
	language,
	finished,
	wpm,
	usesWpm,
	onwpm,
	onjump,
	oncontinue,
	onagain,
}: {
	/** The text just read: the same one the other ways use. */
	passage: Passage;
	/** The document it is from, to place a saved quiz's proving sentences again. */
	doc: Pick<Document, "blocks">;
	/** The document's content hash, which saved quizzes are kept under. None: none is kept. */
	contentHash: string | undefined;
	/** The reader's speed now, and whether this Reading Mode has one (Listen's voice sets its own). */
	wpm: number;
	usesWpm: boolean;
	/** The reader accepted a suggested speed, or undid it. */
	onwpm: (wpm: number) => void;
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
	| "teaser"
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
let questions = $state.raw<QuizQuestion[]>([]);
let places = $state.raw<(Position | undefined)[]>([]);
let answers = $state<(number | null)[]>([]);
/** The reason each question was thrown out for, or null while it counts. */
let thrown = $state<(BadQuestionReason | null)[]>([]);
/** The question whose reasons are open. */
let asking = $state<number>();
/** The quiz in view, as kept on this device: none when it could not be kept. */
let current = $state.raw<SavedQuiz>();
let saved = $state.raw<SavedQuiz[]>([]);
/**
 * `first`: the reader's first time through, whose score is saved when they leave. `review`: a
 * scored quiz opened again, as it was answered. `again`: a scored quiz answered once more,
 * which is saved nowhere.
 */
let mode = $state<"first" | "review" | "again">("first");
/** The speed when the results first showed, which a suggestion is worked out from. */
let baseline = $state(0);
/** The speed before the reader took a suggestion, while Undo can still bring it back. */
let undoTo = $state<number>();
/** The count before the quiz was asked for: what a cancelled request goes back to. */
let beforeMake: AiUsage | undefined;
let settled = false;
/** The speed the quiz's own passage was read at, which may not be the part just read. */
let measured: number | undefined;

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
/** The language of the quiz on screen: a saved one keeps its own. */
const shownTag = $derived(current?.language ?? tag);
const asked = $derived(!consent && !declined);

/** How long after Cancel the counter is read again: the Worker gives the action back by then. */
const RECOUNT_MS = 1_000;
const RECOUNTS = 5;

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
		stage = "teaser";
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
		await moveFocus(held, () => (asked ? noticeHeading : makeButton));
		return;
	}
	stop(STOPPED_BY[blocked], "begin");
}

async function refreshUsage() {
	const mine = attempt;
	const read = await readAiUsage(fetch);
	if (mine === attempt && read.ok) usage = read.value;
}

/**
 * After Cancel the Worker gives the action back, but a little later than the cancel: a count
 * read at once is one too high. The count from before stays on screen, and the real one
 * replaces it once it has come back down, or after a few tries, when something else (another
 * tab) has used an action.
 */
async function recount(before: AiUsage | undefined, mine: number) {
	for (let tries = 1; tries <= RECOUNTS; tries++) {
		await new Promise((resolve) => setTimeout(resolve, RECOUNT_MS));
		if (mine !== attempt) return;
		const read = await readAiUsage(fetch);
		if (mine !== attempt) return;
		if (!read.ok) continue;
		if (!before || read.value.used <= before.used || tries === RECOUNTS) {
			usage = read.value;
			return;
		}
	}
}

const dateOf = (at: number) => dayLabel(localDate(at));

function load(quiz: SavedQuiz, from: "made" | "opened") {
	current = quiz;
	questions = quiz.questions;
	answers = quiz.questions.map(() => null);
	thrown = quiz.questions.map(() => null);
	asking = undefined;
	undoTo = undefined;
	settled = false;
	measured = quiz.wpm ?? undefined;
	if (from === "opened") {
		// The text may not be what the quiz came from: a link only where it still leads to
		// that sentence.
		places = quiz.questions.map((each, i) =>
			placeStillHolds(doc, quiz.places[i], each.evidence),
		);
	}
	if (from === "opened" && quiz.attempt) {
		mode = "review";
		answers = [...quiz.attempt.answers];
		for (const mark of quiz.attempt.thrown) thrown[mark.question] = mark.reason;
		stage = "results";
		baseline = wpm;
		return;
	}
	mode = "first";
	stage = "quiz";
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
	beforeMake = usage;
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
	usage = result.value.usage;
	const found = result.value.questions.map((each) =>
		evidencePosition(sent, each.evidence),
	);
	const speed = passageWpm(passage.words, passage.playedMs);
	const kept = contentHash
		? await saveQuiz(
				{ cache: aiCache() },
				{
					contentHash,
					language: tag,
					lead: leadOf(sent.text),
					start: passage.start,
					wpm: speed ?? null,
					questions: result.value.questions,
					places: found.map((each) => each ?? null),
				},
			)
		: undefined;
	if (mine !== attempt) return;
	places = found;
	if (kept) {
		saved = [kept, ...saved];
		load(kept, "made");
		places = found;
	} else {
		current = undefined;
		questions = result.value.questions;
		answers = questions.map(() => null);
		thrown = questions.map(() => null);
		mode = "first";
		settled = false;
		measured = speed;
		undoTo = undefined;
		asking = undefined;
		stage = "quiz";
	}
	await moveFocus(heldNow, () => quizHeading);
}

async function cancel() {
	const mine = ++attempt;
	controller?.abort();
	cancelled = true;
	// The request is given back by the Worker: show the count from before it was asked for.
	usage = beforeMake;
	stage = "ready";
	await moveFocus(true, () => makeButton);
	void recount(beforeMake, mine);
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
	if (mode === "first") baseline = wpm;
	await moveFocus(true, () => resultsHeading);
}

/** Opens a quiz kept on this device. Nothing is asked of the plan or the reader, nothing is sent. */
async function open(quiz: SavedQuiz) {
	attempt++;
	controller?.abort();
	const held = holdsFocus();
	load(quiz, "opened");
	await moveFocus(held, () =>
		stage === "results" ? resultsHeading : quizHeading,
	);
}

async function answerAgain() {
	mode = "again";
	answers = questions.map(() => null);
	thrown = questions.map(() => null);
	asking = undefined;
	stage = "quiz";
	await moveFocus(true, () => quizHeading);
}

const bad = (n: number) => document.getElementById(`quiz-bad-${n}`);
const reasonButton = (n: number) => document.getElementById(`quiz-why-${n}`);
const putBack = (n: number) => document.getElementById(`quiz-back-${n}`);

async function ask(n: number) {
	asking = n;
	await moveFocus(true, () => reasonButton(n) ?? undefined);
}

async function keep(n: number) {
	asking = undefined;
	await moveFocus(true, () => bad(n) ?? undefined);
}

async function throwOut(n: number, reason: BadQuestionReason) {
	thrown[n] = reason;
	asking = undefined;
	await moveFocus(true, () => putBack(n) ?? undefined);
}

async function restore(n: number) {
	thrown[n] = null;
	await moveFocus(true, () => bad(n) ?? undefined);
}

/**
 * Called when the reader leaves the quiz (and again, harmlessly, as the panel goes): the
 * score of a first attempt is saved now and not before, so a question thrown out while the
 * results were on screen is already out of it. Saved results are never rewritten, so this
 * is the one time one is written. A second try is saved nowhere.
 */
export async function settle() {
	if (settled || mode !== "first" || stage !== "results") return;
	settled = true;
	const result = countScore(
		questions.map((each) => each.answer),
		answers,
		thrown.flatMap((reason, i) => (reason ? [i] : [])),
	);
	const marks = thrown.flatMap((reason, question) =>
		reason ? [{ question, reason }] : [],
	);
	const id = current?.id;
	const outcome = id
		? await recordAttempt(aiCache(), id, {
				answers: [...answers],
				thrown: marks,
				...result,
			})
		: "unknown";
	// An attempt was on record already (another tab settled this quiz): its result is saved.
	if (outcome === "again") return;
	for (const mark of marks)
		trackEvent("quiz_bad_question", { reason: mark.reason });
	const band = scoreBand(result.right, result.counted);
	if (!band) return;
	trackEvent("quiz_finished", { score_band: band });
	const saving = quizResult({
		...result,
		wpm: measured,
	});
	if (!saving) return;
	try {
		await library().addTrainingResult(saving);
	} catch {
		// The Library can't be written right now: the quiz stays on screen and in the cache.
	}
}

/** Settles, then leaves: the panel's next step runs once the score is on its way. */
function leave(next: () => void) {
	void settle();
	next();
}

async function loadSaved() {
	if (!contentHash) return;
	const found = await listQuizzes(aiCache(), contentHash);
	// A quiz made while this was reading is already in the list.
	if (saved.length === 0) saved = found;
}

onMount(() => {
	void loadSaved();
	void begin();
});

onDestroy(() => {
	attempt++;
	controller?.abort();
	void settle();
});

const scoreNow = $derived(
	countScore(
		questions.map((each) => each.answer),
		answers,
		thrown.flatMap((reason, i) => (reason ? [i] : [])),
	),
);
const thrownCount = $derived(thrown.filter(Boolean).length);
/** The speed to offer: only on a first attempt, in a mode that has a speed. */
const suggestion = $derived(
	stage === "results" && mode === "first" && baseline > 0
		? suggestSpeed({ ...scoreNow, wpm: baseline, usesWpm })
		: undefined,
);
const offer = $derived(
	suggestion && suggestion.wpm !== wpm ? suggestion : undefined,
);

function useSpeed(next: number) {
	undoTo = wpm;
	onwpm(next);
}

function undoSpeed() {
	if (undoTo === undefined) return;
	onwpm(undoTo);
	undoTo = undefined;
}

const date = $derived(usage ? resetDate(usage.resetsAt) : undefined);
/** The questions in the Drills' own form. */
const form = $derived(
	questions.map((each) => ({
		q: each.q,
		options: [...each.options],
		correct: each.answer,
	})),
);
const REASONS: Record<
	BadQuestionReason,
	{ choose: () => string; out: () => string }
> = {
	wrong_answer: {
		choose: m.quiz_bad_wrong_answer,
		out: m.quiz_thrown_wrong_answer,
	},
	unclear: { choose: m.quiz_bad_unclear, out: m.quiz_thrown_unclear },
	not_in_text: {
		choose: m.quiz_bad_not_in_text,
		out: m.quiz_thrown_not_in_text,
	},
};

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

{#snippet savedQuizzes()}
	{#if saved.length > 0}
		<section class="saved" aria-labelledby="quiz-saved-title" data-testid="quiz-saved">
			<h3 id="quiz-saved-title" class="title">{m.quiz_saved_title()}</h3>
			<p class="caption text-ink-2">{m.quiz_saved_note()}</p>
			<ul class="saved-list">
				{#each saved as each (each.id)}
					{@const day = dateOf(each.savedAt)}
					<li>
						<button type="button" class="saved-open" data-testid="quiz-saved-open"
							onclick={() => open(each)}>
							<span class="label">
								{each.attempt
									? m.quiz_saved_scored({ date: day, right: each.attempt.right, total: each.attempt.counted })
									: m.quiz_saved_unscored({ date: day })}
							</span>
							<span class="caption text-ink-2" lang={each.language} dir="auto"><bdi>{each.lead}</bdi></span>
						</button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
{/snippet}

<div class="quiz" bind:this={root} data-testid="quiz-me">
	{#if stage === "plan"}
		<p role="status" class="label text-ink-2" data-testid="quiz-checking">{m.quiz_checking()}</p>
		{@render savedQuizzes()}
	{:else if stage === "teaser"}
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
		{@render savedQuizzes()}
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
		{@render savedQuizzes()}
	{:else if stage === "ready"}
		<p class="lead">{m.quiz_lead()}</p>
		{#if asked}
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
		{@render savedQuizzes()}
	{:else if stage === "making"}
		<p role="status" class="lead" data-testid="quiz-making">{m.quiz_making()}</p>
		<div class="actions">
			<button type="button" class="segment border-2 border-ink" bind:this={cancelButton} onclick={cancel}>{m.quiz_cancel()}</button>
		</div>
	{:else if stage === "quiz" && questions.length > 0}
		<h3 class="title" tabindex="-1" bind:this={quizHeading}>{m.quiz_title()}</h3>
		<p role="status" class="caption text-ink-2">{m.quiz_ready({ count: questions.length })}</p>
		{#if mode === "again"}
			<p class="caption text-ink-2" data-testid="quiz-again-note">{m.quiz_again_note()}</p>
		{/if}
		<div lang={shownTag} dir="auto">
			<Quiz
				testid="quiz"
				questions={form}
				{answers}
				onchoose={(question, option) => { answers[question] = option; }}
				onsubmit={score}
			/>
		</div>
		<p class="caption text-ink-2">{m.quiz_can_be_wrong()}</p>
	{:else if stage === "results" && questions.length > 0}
		<h3 class="title" tabindex="-1" bind:this={resultsHeading}>{m.quiz_results_title()}</h3>
		{#if mode === "review" && current}
			<p class="caption text-ink-2" data-testid="quiz-review-note">{m.quiz_review_note()}</p>
		{:else if mode === "again"}
			<p class="caption text-ink-2" data-testid="quiz-again-note">{m.quiz_again_note()}</p>
		{/if}
		<div class="scoring" role="status">
			{#if scoreNow.counted > 0}
				<p class="score" data-testid="quiz-score">{m.quiz_score({ right: scoreNow.right, total: scoreNow.counted })}</p>
			{:else}
				<p class="label" data-testid="quiz-score">{m.quiz_none_counted()}</p>
			{/if}
			{#if thrownCount > 0}
				<p class="caption text-ink-2" data-testid="quiz-thrown-count">{m.quiz_thrown_count({ count: thrownCount })}</p>
			{/if}
		</div>
		{#if mode === "first"}
			{#if offer}
				{@const next = offer}
				<div class="speed" data-testid="quiz-speed">
					<p class="label">{next.direction === "slower"
						? m.quiz_speed_slower({ current: wpm, wpm: next.wpm })
						: m.quiz_speed_faster({ current: wpm, wpm: next.wpm })}</p>
					<button type="button" class="segment border-2 border-ink" data-testid="quiz-speed-use" onclick={() => useSpeed(next.wpm)}>{m.quiz_speed_use({ wpm: next.wpm })}</button>
				</div>
			{/if}
			{#if undoTo !== undefined}
				<div class="speed" data-testid="quiz-speed-set">
					<p class="label" role="status">{m.quiz_speed_set({ wpm })}</p>
					<button type="button" class="segment border-2 border-ink" data-testid="quiz-speed-undo" onclick={undoSpeed}>{m.quiz_speed_undo({ wpm: undoTo })}</button>
				</div>
			{/if}
			<p class="caption text-ink-2">{m.quiz_score_saved_note()}</p>
		{/if}
		{@render counter(true)}
		<ol class="results" lang={shownTag}>
			{#each questions as question, i (i)}
				{@const chosen = answers[i]}
				{@const correct = chosen === question.answer}
				{@const at = places[i]}
				{@const out = thrown[i]}
				<li data-testid="quiz-result" class:out>
					<p class="label"><span class="text-ink-2">{i + 1}.</span> <bdi>{question.q}</bdi></p>
					{#if out}
						<p class="verdict" data-testid="quiz-thrown">{REASONS[out].out()}</p>
					{:else}
						<p class="verdict">
							<strong>{correct ? m.quiz_right() : m.quiz_wrong()}.</strong>
							{#if !correct && chosen !== null && chosen !== undefined}
								{m.quiz_your_answer()} <bdi>{question.options[chosen]}</bdi>
							{/if}
						</p>
						<p>{m.quiz_the_answer()} <strong><bdi>{question.options[question.answer]}</bdi></strong></p>
					{/if}
					<p class="caption text-ink-2">{m.quiz_proof()}</p>
					<blockquote dir="auto" data-testid="quiz-proof">{question.evidence}</blockquote>
					{#if at}
						<button type="button" class="text-button" onclick={() => leave(() => onjump(at))}>{m.quiz_jump()}</button>
					{/if}
					{#if mode === "first"}
						{#if out}
							<button type="button" class="text-button" id="quiz-back-{i}" onclick={() => restore(i)}>{m.quiz_thrown_back()}</button>
						{:else if asking === i}
							<fieldset class="why" data-testid="quiz-why">
								<legend class="caption">{m.quiz_bad_why()}</legend>
								<div class="actions">
									{#each BAD_QUESTION_REASONS as reason, r (reason)}
										<button type="button" class="segment border-2 border-ink" id={r === 0 ? `quiz-why-${i}` : undefined}
											data-testid="quiz-why-{reason}" onclick={() => throwOut(i, reason)}>{REASONS[reason].choose()}</button>
									{/each}
									<button type="button" class="text-button" onclick={() => keep(i)}>{m.quiz_bad_keep()}</button>
								</div>
							</fieldset>
						{:else}
							<button type="button" class="text-button" id="quiz-bad-{i}" data-testid="quiz-bad" onclick={() => ask(i)}>{m.quiz_bad_button()}</button>
						{/if}
					{/if}
				</li>
			{/each}
		</ol>
		<p class="caption text-ink-2">{m.quiz_can_be_wrong()}</p>
		<div class="actions">
			{#if !finished}
				<button type="button" class="button-primary" onclick={() => leave(oncontinue)}>{m.check_keep_reading()}</button>
			{/if}
			<button
				type="button"
				class={finished ? "button-primary" : "segment border-2 border-ink again"}
				onclick={() => leave(onagain)}>{m.check_read_again()}</button>
			{#if mode !== "first"}
				<button type="button" class="segment border-2 border-ink again" data-testid="quiz-answer-again" onclick={answerAgain}>{m.quiz_again()}</button>
			{/if}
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

	.saved {
		display: grid;
		gap: var(--spacing-s-1);
		max-width: 52ch;
		padding-top: var(--spacing-s-3);
		border-top: 2px solid var(--color-rule);
	}

	.saved-list {
		display: grid;
		gap: var(--spacing-s-1);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.saved-open {
		display: grid;
		justify-items: start;
		gap: 2px;
		width: 100%;
		min-height: 44px;
		padding: var(--spacing-s-1) var(--spacing-s-2);
		text-align: start;
		background: transparent;
		color: var(--color-ink);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		overflow-wrap: anywhere;
	}

	.speed {
		display: grid;
		justify-items: start;
		gap: var(--spacing-s-1);
		max-width: 52ch;
		padding-block: var(--spacing-s-2);
		border-block: 2px solid var(--color-ink);
	}

	.scoring {
		display: grid;
		gap: 2px;
	}

	.why {
		display: grid;
		gap: var(--spacing-s-1);
		margin: 0;
		padding: 0;
		border: 0;
	}

	.out .verdict {
		font-weight: 700;
	}

	button:focus-visible,
	a:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}
</style>
