<script lang="ts">
import type { Frame } from "@speeedy/engine";
import { untrack } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import type { ModeProps } from "./modes.ts";
import PacerView from "./PacerView.svelte";
import { frameRange } from "./pacer/follow.ts";
import { type PausedSentence, pausedSentence } from "./paused.ts";

let {
	engine,
	doc,
	clock,
	autoplay = true,
	pauseView = "focus",
	count = null,
}: ModeProps = $props();

// Paused, the reader can see the word's sentence or the whole text in place of the word.
// svelte-ignore state_referenced_locally
let paused = $state(!autoplay);
let sentence = $state.raw<PausedSentence | null>(null);
// The start countdown shows its number where the word will be: nothing else is on the stage.
const counting = $derived(count !== null);
const full = $derived(paused && !counting && pauseView === "fulltext");

// The word is written straight into these nodes from the engine's frame events.
// Nothing about the word is reactive state, so playing never re-renders the component.
let word: HTMLElement | undefined;
let before: HTMLElement | undefined;
let pivot: HTMLElement | undefined;
let after: HTMLElement | undefined;

$effect(() => {
	const current = engine;
	let words = "";
	const show = (frame: Frame) => {
		if (before) before.textContent = frame.orp.before;
		if (pivot) pivot.textContent = frame.orp.pivot;
		if (after) after.textContent = frame.orp.after;
		// A chunk of several words is set smaller so it still fits beside the axis.
		const next = String(frame.words);
		if (word && next !== words) {
			words = next;
			word.style.setProperty("--words", next);
		}
	};
	// The handlers run inside the effect when it plays: untrack keeps it off their state.
	const place = () =>
		untrack(() => {
			sentence = current.frame
				? pausedSentence(doc, frameRange(current.frame))
				: null;
		});
	const stops = [
		current.on("frameShown", ({ frame }) => show(frame)),
		// A rewind or seek while paused moves the Cursor without a `frameShown`.
		current.on("seek", () => {
			if (current.frame) show(current.frame);
			place();
		}),
		current.on("play", () =>
			untrack(() => {
				paused = false;
			}),
		),
		current.on("pause", () =>
			untrack(() => {
				paused = true;
				place();
			}),
		),
		current.on("end", () =>
			untrack(() => {
				paused = true;
				place();
			}),
		),
	];
	if (current.frame) show(current.frame);
	place();
	if (autoplay) current.play();
	return () => {
		current.pause();
		for (const stop of stops) stop();
	};
});
</script>

<!-- The word stays mounted under the full text: its nodes are written to directly. -->
<section class="stage" data-testid="stage" data-surface aria-label={m.reader_stage_label()} hidden={full}>
	<div class="axis" data-axis aria-hidden="true"></div>
	<p class="word" class:counting data-testid="word" bind:this={word}><span class="side before" data-part="before" bind:this={before}></span><span class="pivot" data-part="pivot" bind:this={pivot}></span><span class="side after" data-part="after" bind:this={after}></span></p>
	{#if counting}
		<p class="count numeral" data-testid="countdown" role="status">{count}</p>
	{/if}
	{#if paused && !counting && pauseView === "context" && sentence}
		<p class="context" data-testid="paused-sentence" aria-label={m.reader_paused_sentence_label()}>
			{sentence.before}<mark>{sentence.now}</mark>{sentence.after}
		</p>
	{/if}
</section>
{#if full}
	<PacerView
		{engine}
		{doc}
		still
		autoplay={false}
		{clock}
		testid="paused-text"
		label={m.reader_paused_text_label()}
	/>
{/if}

<style>
	/* The stage is as wide as <main>, so its 35% is the page's reading axis. */
	.stage {
		position: relative;
		display: flex;
		align-items: center;
		min-height: 36vh;
		overflow-x: clip;
	}

	/* The page draws the axis from 861px up. Below that, the stage draws its own. */
	.axis {
		position: absolute;
		inset-block: 0;
		left: 35%;
		width: 3px;
		background: var(--color-red);
	}

	@media (min-width: 861px) {
		.axis {
			display: none;
		}
	}

	/* A box centred on the axis, with the pivot letter in the middle column. The word is
	   cut in and out: no transition, no animation, no opacity. */
	.word {
		position: relative;
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		width: calc(70% + 3px);
		margin: 0;
		font-family: var(--font-word);
		/* A theme's word face can run wider than Archivo; --word-scale evens it out. */
		font-size: calc(
			clamp(2.25rem, 1rem + 5.5vw, 5.5rem) * var(--word-scale, 1) /
				(1 + (var(--words, 1) - 1) * 0.45)
		);
		font-weight: 600;
		font-variation-settings: "wdth" 100;
		line-height: 1.1;
		white-space: nowrap;
	}

	/* The number stands where the word will be, so the word keeps its room and does not shift. */
	.word.counting {
		visibility: hidden;
	}

	.count {
		position: absolute;
		inset-block: 0;
		left: 0;
		display: grid;
		place-items: center;
		width: calc(70% + 3px);
		margin: 0;
		font-size: clamp(4rem, 2rem + 8vw, 8rem);
		line-height: 1;
		/* In the pivot's red, so the axis runs into the digit and does not cut through it. */
		color: var(--color-red);
	}

	.before {
		justify-self: end;
	}

	.after {
		justify-self: start;
	}

	.pivot {
		color: var(--color-red);
	}

	.stage[hidden] {
		display: none;
	}

	/* The sentence sits along the foot of the stage, so pausing never moves the page. */
	.context {
		position: absolute;
		inset-inline: 0;
		bottom: var(--spacing-s-2);
		margin: 0;
		max-width: 60ch;
		padding-inline: var(--spacing-gutter);
		font-size: 1.125rem;
		line-height: 1.5;
		color: var(--color-ink-2);
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	.context mark {
		background: none;
		color: var(--color-ink);
		box-shadow: inset 0 -3px 0 var(--color-red);
	}
</style>
