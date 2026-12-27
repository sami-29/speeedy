<script lang="ts">
import { onMount, tick } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { deviceStorage } from "../device-storage.ts";
import {
	CHECK_WAYS,
	type CheckWay,
	loadCheckWay,
	saveCheckWay,
} from "./check-prefs.ts";
import type { Passage } from "./passage.ts";
import { sharedWords } from "./shared-words.ts";

let {
	passage,
	finished,
	language,
	onclose,
	oncontinue,
	onagain,
	onstop,
}: {
	/** The text just read, for the amount and for showing it again. */
	passage: Passage;
	/** Whether the reader reached the end: there is nothing left to keep reading. */
	finished: boolean;
	/** BCP 47 tag of the text, `und` when it is not known. */
	language: string;
	/** Close and Escape: back to the button. */
	onclose: () => void;
	/** "Keep reading": the panel is done and reading goes on. */
	oncontinue: () => void;
	/** "Read this part again": back to where the passage began. */
	onagain: () => void;
	/** "Don't offer this again": the button is off on this device. */
	onstop: () => void;
} = $props();

const names = { type: m.check_type_name, think: m.check_think_name };
let way = $state(loadCheckWay(deviceStorage()));
let answer = $state("");
let answerHeading = $state<HTMLHeadingElement>();

/** The shell can protect a draft from external playback without seeing the text. */
export function hasAnswer() {
	return answer.length > 0;
}

function choose(choice: CheckWay) {
	way = choice;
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

onMount(() => heading?.focus());

async function show() {
	shown = true;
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
	<div class="column" class:wide={shown && way === "type"}>
		<div class="head">
			<h2 id="check-title" class="headline" tabindex="-1" bind:this={heading}>{m.check_title()}</h2>
			<button type="button" class="segment border-2 border-ink" onclick={onclose}>{m.check_close()}</button>
		</div>
		<div class="rule-heavy" aria-hidden="true"></div>

		{#if !shown}
			<div class="segment-group ways" role="group" aria-label={m.check_ways()}>
				{#each CHECK_WAYS as choice (choice)}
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
						aria-describedby="check-private"></textarea>
				</div>
			{:else}
				<p class="lead text-ink-2">{m.check_think_task()}</p>
			{/if}
			<div class="actions">
				<button type="button" class="button-primary" bind:this={showButton} onclick={show}>{m.check_show()}</button>
				{#if way === "type"}
					<p class="caption text-ink-2" id="check-private">{m.check_private()}</p>
				{/if}
			</div>
			<div class="foot rule-2">
				<p role="status" class="caption text-ink-2">{stopped ? m.check_stopped() : ""}</p>
				{#if !stopped}
					<button type="button" class="text-button" onclick={stop}>{m.check_stop_offering()}</button>
				{/if}
			</div>
		{:else}
			{@const matches = way === "type" && answer.trim() ? sharedWords(passage.blocks, answer, language) : undefined}
			<div class="comparison">
				{#if way === "type"}
					<section class="answer" aria-labelledby="check-answer-title">
						<h3 class="title" tabindex="-1" id="check-answer-title" bind:this={answerHeading}>{m.check_answer_title()}</h3>
						{#if matches}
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
		flex-wrap: wrap;
	}

	textarea {
		width: 100%;
		min-height: 5rem;
		padding: var(--spacing-s-2);
		resize: vertical;
		background: var(--color-paper);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-card);
		font-size: 1.125rem;
		line-height: 1.5;
	}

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
