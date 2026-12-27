<script lang="ts">
import { onMount, tick } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import type { Passage } from "./passage.ts";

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

/** What "Check yourself" is, so far: one way to do it. Tickets 111 and 112 add the others. */
let shown = $state(false);
let stopped = $state(false);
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
	textHeading?.focus();
}

async function stop() {
	stopped = true;
	onstop();
	// The button the reader pressed is gone: keep the keyboard in the panel.
	await tick();
	showButton?.focus();
}
</script>

<section class="check" aria-labelledby="check-title" data-testid="check-panel">
	<div class="column">
		<div class="head">
			<h2 id="check-title" class="headline" tabindex="-1" bind:this={heading}>{m.check_title()}</h2>
			<button type="button" class="segment border-2 border-ink" onclick={onclose}>{m.check_close()}</button>
		</div>
		<div class="rule-heavy" aria-hidden="true"></div>

		{#if !shown}
			<p class="caption text-ink-2" data-testid="check-amount">{amount}</p>
			<!-- Ticket 111 puts the row of choices here, above the task, once there are two. -->
			<div class="way">
				<h3 class="title" data-testid="check-way">{m.check_think_name()}</h3>
				<p class="lead text-ink-2">{m.check_think_task()}</p>
			</div>
			<div class="actions">
				<button type="button" class="button-primary" bind:this={showButton} onclick={show}>{m.check_show()}</button>
			</div>
			<div class="foot rule-2">
				<p role="status" class="caption text-ink-2">{stopped ? m.check_stopped() : ""}</p>
				{#if !stopped}
					<button type="button" class="text-button" onclick={stop}>{m.check_stop_offering()}</button>
				{/if}
			</div>
		{:else}
			<h3 class="title" tabindex="-1" id="check-text-title" bind:this={textHeading}>{m.check_text_title()}</h3>
			<div class="passage" role="region" aria-labelledby="check-text-title" lang={tag} data-testid="check-text">
				{#each passage.blocks as block, i (i)}
					<p dir="auto" class:heading={block.kind === "heading"}>{block.text}</p>
				{/each}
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

	.way {
		display: grid;
		gap: var(--spacing-s-1);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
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
