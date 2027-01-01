<script lang="ts">
import type { Document, Position } from "@speeedy/contracts";
import { onMount, tick, untrack } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { aiFeatures } from "../ai/features.svelte.ts";
import { quizOffered } from "../ai/prefs.ts";
import { deviceStorage } from "../device-storage.ts";
import { acceptsAnswer } from "./blank-answer.ts";
import { pickBlanks } from "./blanks.ts";
import {
	CHECK_WAYS,
	type CheckWay,
	loadCheckWay,
	saveCheckWay,
} from "./check-prefs.ts";
import type { Passage } from "./passage.ts";
import QuizMeView from "./QuizMeView.svelte";
import { markedParts, sharedWords } from "./shared-words.ts";

let {
	passage,
	doc,
	contentHash,
	wpm,
	usesWpm,
	frequencies,
	finished,
	language,
	aiHidden,
	onwpm,
	onfinish,
	onclose,
	oncontinue,
	onagain,
	onjump,
	onstop,
}: {
	/** The text just read, for the amount and for showing it again. */
	passage: Passage;
	/** The document, so a saved quiz can place its proving sentences again. */
	doc: Pick<Document, "blocks">;
	/** Its content hash, which saved quizzes are kept under, or none. */
	contentHash: string | undefined;
	/** The reader's speed, and whether this Reading Mode has one. */
	wpm: number;
	usesWpm: boolean;
	frequencies: ReadonlyMap<string, number> | undefined;
	/** Whether the reader reached the end: there is nothing left to keep reading. */
	finished: boolean;
	/** BCP 47 tag of the text, `und` when it is not known. */
	language: string;
	/** Whether "Hide AI features" is on: no AI choice is shown. */
	aiHidden: boolean;
	/** Quiz me's suggested speed, taken or undone. */
	onwpm: (wpm: number) => void;
	/** "Show the text": the check is done, this way. */
	onfinish: (way: CheckWay) => void;
	/** Close and Escape: back to the button. */
	onclose: () => void;
	/** "Keep reading": the panel is done and reading goes on. */
	oncontinue: () => void;
	/** "Read this part again": back to where the passage began. */
	onagain: () => void;
	/** Quiz me's "Go to this sentence": close the panel and read from that place. */
	onjump: (at: Position) => void;
	/** "Don't offer this again": the button is off on this device. */
	onstop: () => void;
} = $props();

const names = {
	type: m.check_type_name,
	blanks: m.check_blanks_name,
	think: m.check_think_name,
	quiz: m.quiz_beta,
};
let preferred = $state(loadCheckWay(deviceStorage()));
// Quiz me is chosen for this visit only: it is never the way a panel opens in, so a reader
// without Plus is not met by its offer every time.
let quizChosen = $state(false);
// A quiz being made, answered or marked stays in the panel, hidden, while the reader tries
// another way: it is still there when they come back. Before that, coming back looks at the
// plan and the count afresh.
let quizView = $state<ReturnType<typeof QuizMeView>>();
let guesses = $state<string[]>([]);
let answer = $state("");
let answerHeading = $state<HTMLHeadingElement>();

/** The shell can protect a draft from external playback without seeing the text. */
export function hasAnswer() {
	return answer.length > 0 || guesses.some(Boolean) || !!quizView?.hasAnswer();
}

function choose(choice: CheckWay | "quiz") {
	if (choice === "quiz") {
		quizChosen = true;
		return;
	}
	quizChosen = false;
	preferred = choice;
	saveCheckWay(deviceStorage(), choice);
}

function leaveField(event: KeyboardEvent) {
	if (event.key !== "Escape") return;
	event.preventDefault();
	if (!event.isComposing) showButton?.focus();
}

let shown = $state(false);
let stopped = $state(false);
let panel = $state<HTMLElement>();
let heading = $state<HTMLHeadingElement>();
let textHeading = $state<HTMLHeadingElement>();
let showButton = $state<HTMLButtonElement>();

const minutes = $derived(Math.round(passage.playedMs / 60_000));
const words = $derived(passage.words.toLocaleString());
const amount = $derived(
	minutes >= 2
		? m.check_amount_minutes({ minutes, words })
		: minutes === 1
			? m.check_amount_minute({ words })
			: m.check_amount_words({ words }),
);
const tag = $derived(language === "und" ? undefined : language);

// Read once, as the panel opens: a flag that arrives later never adds a choice to the row.
const quizOn = untrack(() => aiFeatures.quiz);
const quizShown = $derived(quizOn && quizOffered(language, aiHidden));

// Exclude answers printed on the panel itself, including the amount read.
const blanks = $derived(
	frequencies
		? pickBlanks(
				passage.blocks,
				frequencies,
				language,
				[
					m.check_title(),
					m.check_close(),
					...CHECK_WAYS.map((choice) => names[choice]()),
					...(quizShown ? [names.quiz()] : []),
					amount,
					m.check_blanks_task(),
					m.check_blank_gap(),
					m.check_show(),
					m.check_private(),
					m.check_stop_offering(),
					m.check_stopped(),
				].join(" "),
			)
		: [],
);
const ways = $derived([
	...CHECK_WAYS.filter((choice) => choice !== "blanks" || blanks.length),
	...(quizShown ? (["quiz"] as const) : []),
]);
// If counting finishes late, being in the field or showing the text has already locked in the choice.
const way = $derived<CheckWay | "quiz">(
	quizChosen && quizShown
		? "quiz"
		: ways.includes(preferred)
			? preferred
			: "type",
);
const accepted = $derived(
	blanks.map(({ word }, i) => acceptsAnswer(word, guesses[i] ?? "", language)),
);

const matches = $derived.by(() => {
	if (way === "type" && answer.trim())
		return sharedWords(passage.blocks, answer, language);
	if (way === "blanks")
		return passage.blocks.map(({ text }, i) =>
			markedParts(
				text,
				blanks
					.filter((blank, j) => blank.block === i && accepted[j])
					.map(({ start, word }) => ({
						index: start,
						end: start + word.length,
					})),
			),
		);
});

onMount(() => heading?.focus());

async function show() {
	if (way === "quiz") return;
	preferred = way;
	shown = true;
	onfinish(way);
	await tick();
	panel?.scrollTo(0, 0);
	(answerHeading ?? textHeading)?.focus();
}

async function stop() {
	stopped = true;
	onstop();
	// The button the reader pressed is gone: keep the keyboard in the panel.
	await tick();
	showButton?.focus();
}
</script>

<section bind:this={panel} class="check" aria-labelledby="check-title" data-testid="check-panel">
	<div class="column" class:wide={shown && way !== "think"}>
		<div class="head">
			<h2 id="check-title" class="headline" tabindex="-1" bind:this={heading}>{m.check_title()}</h2>
			<button type="button" class="segment border-2 border-ink" onclick={onclose}>{m.check_close()}</button>
		</div>
		<div class="rule-heavy" aria-hidden="true"></div>

		{#if !shown}
			<div class="segment-group ways" class:four={ways.length > 3} role="group" aria-label={m.check_ways()}>
				{#each ways as choice (choice)}
					<button type="button" class="segment" aria-pressed={way === choice}
						onclick={() => choose(choice)}>{names[choice]()}</button>
				{/each}
			</div>
			<p class="caption text-ink-2" data-testid="check-amount">{amount}</p>
			{#if way === "type"}
				<div class="way">
					<label class="label" for="check-notes">{m.check_type_task()}</label>
					<textarea id="check-notes" rows="5" lang={tag} dir="auto" bind:value={answer}
						autocomplete="off" spellcheck="false" onkeydown={leaveField}
						onfocus={() => { preferred = "type"; }}
						aria-describedby="check-private"></textarea>
				</div>
			{:else if way === "blanks"}
				<div class="way">
					<p class="label">{m.check_blanks_task()}</p>
					<div class="passage prompts" lang={tag}>
						{#each blanks as blank, i (i)}
							<p dir="auto">{blank.before}<input type="text" dir="auto" bind:value={guesses[i]}
								autocomplete="off" spellcheck="false" onkeydown={leaveField}
								aria-label={m.check_blank_label({number:i+1})}
								aria-describedby={`check-sentence-${i} check-private`} />{blank.after}</p>
							<span hidden id={`check-sentence-${i}`}>{blank.before} {m.check_blank_gap()} {blank.after}</span>
						{/each}
					</div>
				</div>
			{:else if way === "think"}
				<p class="lead text-ink-2">{m.check_think_task()}</p>
			{/if}
			{#if quizShown && (way === "quiz" || quizView?.started())}
				<div hidden={way !== "quiz"}>
					<QuizMeView
						bind:this={quizView}
						{passage}
						{doc}
						{contentHash}
						{language}
						{finished}
						{wpm}
						{usesWpm}
						{onwpm}
						{onjump}
						{oncontinue}
						{onagain}
					/>
				</div>
			{/if}
			{#if way !== "quiz"}
				<div class="actions">
					<button type="button" class="button-primary" bind:this={showButton} onclick={show}>{m.check_show()}</button>
					{#if way !== "think"}
						<p class="caption text-ink-2" id="check-private">{m.check_private()}</p>
					{/if}
				</div>
			{/if}
			{#if !(way === "quiz" && quizView?.started())}
				<div class="foot rule-2">
					<p role="status" class="caption text-ink-2">{stopped ? m.check_stopped() : ""}</p>
					{#if !stopped}
						<button type="button" class="text-button" onclick={stop}>{m.check_stop_offering()}</button>
					{/if}
				</div>
			{/if}
		{:else}
			<div class="comparison">
				{#if way !== "think"}
					<section class="answer" aria-labelledby="check-answer-title">
						<h3 class="title" tabindex="-1" id="check-answer-title" bind:this={answerHeading}>{m.check_answer_title()}</h3>
						{#if way === "blanks"}
							{#each blanks as blank, i (i)}
								{@const guess = guesses[i] ?? ""}
								<div>
									<p class="notes" lang={tag} dir="auto">{blank.before}<strong><bdi>{guess.trim() ? guess : "____"}</bdi></strong>{blank.after}</p>
									{#if !accepted[i]}
										<p class="correction text-ink-2">
											{#if !guess.trim()}{m.check_empty()} {/if}
											{m.check_blank_was()} <bdi lang={tag}>{blank.word}</bdi>
										</p>
									{/if}
								</div>
							{/each}
						{:else if matches}
							<p class="notes" lang={tag} dir="auto">{answer}</p>
							<p class="caption text-ink-2">{m.check_shared()}</p>
						{:else}
							<p class="text-ink-2">{m.check_empty()}</p>
						{/if}
					</section>
				{/if}
				<section aria-labelledby="check-text-title">
					<h3 class="title" tabindex="-1" id="check-text-title" bind:this={textHeading}>{m.check_text_title()}</h3>
					<div class="passage" lang={tag} data-testid="check-text">
						{#each passage.blocks as block, i (i)}
							<p dir="auto" class:heading={block.kind === "heading"}>
								{#if matches}
									{#each matches[i] ?? [] as part, j (j)}
										{#if part.shared}<mark>{part.text}</mark>{:else}{part.text}{/if}
									{/each}
								{:else}
									{block.text}
								{/if}
							</p>
						{/each}
					</div>
				</section>
			</div>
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
</section>

<style>
	/* Fills the reader, over the text and the playback controls. Part of the page, so no
	   shadow, blur or edge: the paper ground and the column are all there is. */
	.check {
		position: absolute;
		inset: 0;
		z-index: 5;
		overflow-y: auto;
		container-type: size;
		background: var(--color-paper);
		color: var(--color-ink);
		font-family: var(--font-sans);
	}

	.column {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--spacing-s-3);
		align-content: start;
		max-width: calc(44rem + 2 * var(--spacing-gutter));
		margin-inline: auto;
		padding: var(--spacing-s-3) var(--spacing-gutter) var(--spacing-s-4);
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-2);
	}

	h2,
	h3,
	p {
		margin: 0;
	}

	h2:focus-visible,
	h3:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}

	.ways {
		justify-self: start;
		max-width: 100%;
	}

	/* Four choices do not fit a phone in one row: two by two, each its own bordered segment. */
	@container (max-width: 32rem) {
		.ways.four {
			display: grid;
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: var(--spacing-s-1);
			justify-self: stretch;
			border: 0;
		}

		.ways.four button {
			border: 2px solid var(--color-ink);
			border-radius: var(--radius-control);
		}
	}

	@container (max-width: 24rem) {
		.ways button {
			padding-inline: var(--spacing-s-1);
		}
	}

	.prompts {
		line-height: 1.9;
	}

	input {
		width: 10ch;
		max-width: 100%;
		min-height: 44px;
		background: var(--color-paper);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		padding-inline: var(--spacing-s-1);
	}

	.correction {
		overflow-wrap: anywhere;
	}

	textarea {
		width: 100%;
		min-height: 5rem;
		padding: var(--spacing-s-2);
		resize: vertical;
		background: var(--color-paper);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		font-size: 1.125rem;
		line-height: 1.5;
	}

	input:focus,
	textarea:focus {
		border-color: var(--color-accent-ink);
		outline: 2px solid var(--color-accent-ink);
	}

	.comparison,
	.comparison section {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		gap: var(--spacing-s-2);
	}

	.comparison {
		gap: var(--spacing-s-4);
		align-items: start;
	}

	@container (min-width: 48rem) {
		.wide {
			max-width: calc(56rem + 2 * var(--spacing-gutter));
		}

		.wide .comparison {
			grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
		}

		.answer {
			position: sticky;
			top: var(--spacing-s-2);
			max-height: calc(100cqh - 2 * var(--spacing-s-2));
			overflow-y: auto;
			padding: var(--spacing-s-1);
			margin: calc(-1 * var(--spacing-s-1));
		}
	}

	.notes {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 1.125rem;
		line-height: 1.6;
	}

	mark {
		background: transparent;
		color: var(--color-accent-ink);
		font-weight: 800;
		text-decoration: underline 2px;
		text-underline-offset: 0.2em;
	}

	.way {
		display: grid;
		gap: var(--spacing-s-1);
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

	.foot {
		display: grid;
		justify-items: start;
		gap: var(--spacing-s-1);
		padding-top: var(--spacing-s-2);
	}

	.foot [role="status"]:empty {
		display: none;
	}

	/* The text, as running prose in a measure that reads well. */
	.passage {
		display: grid;
		gap: var(--spacing-s-2);
		max-width: 52ch;
		font-size: 1.125rem;
		line-height: 1.6;
	}

	.passage p {
		overflow-wrap: anywhere;
	}

	.passage .heading {
		font-weight: 700;
	}

	:is(button):focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}
</style>
