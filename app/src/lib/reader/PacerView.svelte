<script lang="ts">
import { type Snippet, untrack } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { DEFAULT_DISPLAY_SETTINGS, textStyle } from "./display/settings.ts";
import type { ModeProps } from "./modes.ts";
import { type PacerDom, renderPacer } from "./pacer/dom.ts";
import { followCursor } from "./pacer/follow.ts";

/**
 * What a mode built on this view can change. Listen marks the spoken word or sentence in
 * place of the Cursor's Frame, names the pane for what it is, and adds its own controls.
 */
type Extras = {
	/** Takes over marking the text. Returns what stops it. It runs before the Engine plays. */
	follow?: (view: PacerDom, pane: HTMLElement) => () => void;
	/** The pane's accessible name. */
	label?: string;
	testid?: string;
	/** Controls that belong to the mode, shown under the text. */
	below?: Snippet;
	/**
	 * Only show the text and follow the Cursor: never play or pause the Engine. RSVP's
	 * paused full text, which another view owns the Engine for.
	 */
	still?: boolean;
};

let {
	engine,
	doc,
	autoplay = true,
	aids = DEFAULT_DISPLAY_SETTINGS,
	follow,
	label,
	testid = "pacer",
	below,
	still = false,
}: ModeProps & Extras = $props();

// The face, size and spacing the reader picked, as custom properties for the styles below.
const textVars = $derived(
	Object.entries(textStyle(aids))
		.map(([name, value]) => `${name}: ${value}`)
		.join("; "),
);

let pane: HTMLElement | undefined;
let text: HTMLElement | undefined;

// The text is drawn once; after that the Engine's Frames only change the state of the few
// nodes that moved. Nothing about the highlight is reactive state, so playing never
// re-renders this component. Leaving pauses the Engine, like every mode's view.
$effect(() => {
	const current = engine;
	const document = doc;
	if (!pane || !text) return;
	const view = renderPacer(pane, text, document, {
		image: m.reader_pacer_image(),
	});
	const frame: HTMLElement = pane;
	const takeOver = untrack(() => follow);
	// What the mode's follower reads is its own business: only the Engine and the Document
	// make this view start over.
	const stop = takeOver
		? untrack(() => takeOver(view, frame))
		: followCursor(current, view.show);
	// A change of the pane's size, or of the text's with its face or size, moves the current
	// line: put it back in view.
	const observer = new ResizeObserver(() => view.reveal());
	observer.observe(pane);
	observer.observe(text);
	// Playing runs the Engine's listeners here; whatever they read must not restart the view.
	const owns = !untrack(() => still);
	if (owns && untrack(() => autoplay)) untrack(() => current.play());
	return () => {
		if (owns) current.pause();
		observer.disconnect();
		stop();
		view.dispose();
	};
});
</script>

<div class="poster pacer">
	<!-- The axis is drawn by the page; the text begins one gap to its right. -->
	<!-- The pane scrolls, so the keyboard has to reach it (axe: scrollable-region-focusable). -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<section
		class="pane"
		data-testid={testid}
		data-surface
		aria-label={label ?? m.reader_pacer_label()}
		tabindex="0"
		bind:this={pane}
	>
		<div class="text" style={textVars} bind:this={text}></div>
	</section>
	{#if below}
		<div class="below" data-chrome>{@render below()}</div>
	{/if}
</div>

<style>
	.pacer {
		padding-top: var(--spacing-s-2);
	}

	@media (min-width: 861px) {
		.pane,
		.below {
			grid-column: 2;
		}
	}

	.below {
		min-width: 0;
	}

	/* In the focus state the page takes the room app.css gives the reading surface. */
	:global(:root[data-focus="on"]) .pane {
		height: var(--focus-surface-height);
	}

	/* A heavy rule above and below frames the stretch of text, as the stage's track does. */
	.pane {
		min-width: 0;
		height: clamp(16rem, 46vh, 38rem);
		overflow-y: auto;
		overscroll-behavior: contain;
		border-block: var(--rule-heavy) solid var(--color-ink);
		padding-block: var(--spacing-s-3);
		scroll-behavior: auto;
	}

	/* On a phone the page fits the screen (app.css), so the pane gives up height to the
	   controls below it rather than push the page into a scroll. */
	@media (max-width: 860px) {
		/* The pane and the controls below it become rows of the page's column. */
		:global(:root[data-reader]:not([data-focus="on"])) .pacer {
			display: contents;
		}

		/* It starts at its usual height and gives way down to 8rem. */
		:global(:root[data-reader]:not([data-focus="on"])) .pane {
			flex: 0 1 clamp(16rem, 46vh, 38rem);
			height: auto;
			min-height: 8rem;
			margin-top: var(--spacing-s-2);
		}

		/* The gutter the poster row gave them. */
		:global(:root[data-reader]:not([data-focus="on"])) :is(.pane, .below) {
			margin-inline: var(--spacing-gutter);
		}

		:global(:root[data-reader]:not([data-focus="on"])) .below {
			flex-shrink: 0;
			margin-top: var(--spacing-s-3);
		}
	}

	.text {
		display: grid;
		gap: var(--spacing-s-2);
		max-width: 52ch;
		font-family: var(--aid-font, inherit);
		font-size: calc(clamp(1.25rem, 1.1rem + 0.5vw, 1.5rem) * var(--aid-size, 1));
		line-height: 1.55;
		letter-spacing: var(--aid-spacing, normal);
		word-spacing: var(--aid-word-spacing, normal);
		overflow-wrap: anywhere;
	}

	.text > :global(*) {
		min-width: 0;
		margin: 0;
	}

	/* A block entirely before the current one has been read. */
	.text :global([data-read]) {
		color: var(--color-ink-3);
	}

	/* Words in the current block. Read words are faint; the word ahead is plain ink; the
	   current Frame is plain ink with a 4px vermilion underline, the one red thing in the
	   text. Only colour and an inset shadow change, so the lines never shift. */
	.text :global([data-state="read"]) {
		color: var(--color-ink-3);
	}

	.text :global([data-state="now"]) {
		box-shadow: inset 0 -4px 0 var(--color-red);
	}

	/* A voice that sends no word boundaries marks the whole sentence. A thinner rule says it
	   is the sentence, not a word, that is being read. */
	:global(.pane[data-granularity="sentence"] [data-state="now"]) {
		box-shadow: inset 0 -2px 0 var(--color-red);
	}

	.text :global([data-em]) {
		font-style: italic;
	}

	.text :global([data-strong]) {
		font-weight: 750;
	}

	.text :global(a) {
		text-decoration: underline;
	}

	/* Headings: heavy and condensed, a rule above the section heads. */
	.text :global([data-kind="heading"]) {
		margin-top: var(--spacing-s-4);
		font-size: calc(1.25rem * var(--aid-size, 1));
		font-weight: 830;
		line-height: 1;
		letter-spacing: -0.02em;
		font-variation-settings: "wdth" 82;
	}

	.text :global([data-kind="heading"][data-level="1"]) {
		font-size: calc(clamp(2rem, 1.4rem + 2.4vw, 3rem) * var(--aid-size, 1));
		line-height: 0.95;
	}

	.text :global([data-kind="heading"][data-level="2"]) {
		font-size: calc(1.75rem * var(--aid-size, 1));
	}

	.text :global([data-kind="heading"][data-level="1"]),
	.text :global([data-kind="heading"][data-level="2"]) {
		padding-top: var(--spacing-s-2);
		border-top: 2px solid var(--color-ink);
	}

	.text > :global([data-kind]:first-child) {
		margin-top: 0;
		padding-top: 0;
		border-top: 0;
	}

	.text :global([role="list"]) {
		display: grid;
		gap: var(--spacing-s-1);
	}

	.text :global([data-kind="list-item"]) {
		position: relative;
		margin-left: calc(var(--depth, 0) * 1.5em);
		padding-left: 1.75em;
	}

	.text :global([data-kind="list-item"])::before {
		content: attr(data-marker);
		position: absolute;
		left: 0;
		font-weight: 750;
		font-feature-settings: "tnum";
	}

	.text :global([data-kind="quote"]) {
		padding-left: var(--spacing-s-2);
		border-left: var(--rule-heavy) solid var(--color-ink);
		font-weight: 500;
	}

	.text :global([data-kind="code"]) {
		padding-left: var(--spacing-s-2);
		border-left: 2px solid var(--color-ink);
		font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
		font-size: 0.85em;
		line-height: 1.6;
		white-space: pre-wrap;
	}

	.text :global([data-kind="table-text"]) {
		padding-block: var(--spacing-s-1);
		border-bottom: 2px solid var(--color-rule);
		font-size: calc(1rem * var(--aid-size, 1));
		font-weight: 500;
		font-feature-settings: "tnum";
	}

	.text :global([data-kind="caption"]) {
		font-size: calc(0.8125rem * var(--aid-size, 1));
		font-weight: 600;
		line-height: 1.5;
		color: var(--color-ink-2);
	}

	/* An image has no bytes here: a stroked place with the word and its alt text. */
	.text :global([data-kind="image-placeholder"]) {
		padding: var(--spacing-s-2);
		border: 2px solid var(--color-ink);
	}

	.text :global([data-kind="image-placeholder"] .tag) {
		display: block;
		font-size: calc(0.9375rem * var(--aid-size, 1));
		font-weight: 750;
		line-height: 1.5;
	}

	.text :global([data-kind="image-placeholder"] .alt) {
		margin: var(--spacing-s-1) 0 0;
	}
</style>
