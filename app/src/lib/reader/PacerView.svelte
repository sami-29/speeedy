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
	 * Shown in the text's place while `textHidden`: Listen's One-word view. The text stays
	 * drawn and followed underneath, so changing view never starts it over.
	 */
	stage?: Snippet;
	textHidden?: boolean;
	/**
	 * Only show the text and follow the Cursor: never play or pause the Engine. RSVP's
	 * paused full text, which another view owns the Engine for.
	 */
	still?: boolean;
	/**
	 * A tap on a word takes the reader there, or to the start of its sentence (the reader
	 * shell reads `data-seekable`). A view that plays the Engine itself takes taps on a word
	 * whenever it is paused.
	 */
	seekable?: "word" | "sentence";
};

let {
	engine,
	doc,
	highlights = [],
	autoplay = true,
	aids = DEFAULT_DISPLAY_SETTINGS,
	follow,
	label,
	testid = "pacer",
	below,
	still = false,
	seekable,
	stage,
	textHidden = false,
}: ModeProps & Extras = $props();

// The face, size and spacing the reader picked, as custom properties for the styles below.
const textVars = $derived(
	Object.entries(textStyle(aids))
		.map(([name, value]) => `${name}: ${value}`)
		.join("; "),
);

// Paused, a tap on a word moves the reader there; playing, a tap pauses.
let idle = $state(true);
$effect(() => {
	const current = engine;
	idle = !current.playing;
	const stops = [
		current.on("play", () => {
			idle = false;
		}),
		current.on("pause", () => {
			idle = true;
		}),
		current.on("end", () => {
			idle = true;
		}),
	];
	return () => {
		for (const stop of stops) stop();
	};
});

let pane: HTMLElement | undefined;
let text: HTMLElement | undefined;
let rendered: PacerDom | undefined;

// Listen changes height as its controls open and close. Headings, paragraphs and gaps
// do not share a baseline grid. Check just the two edge lines, even in a long book.
function showWholeLines(frame: HTMLElement, content: HTMLElement) {
	content.style.clipPath = "";
	const box = frame.getBoundingClientRect();
	const top = box.top + frame.clientTop;
	const bottom = top + frame.clientHeight;
	const middle = box.left + box.width / 2;
	// Safari before 18.4 has only the older call.
	const lineAt = (y: number) =>
		document.caretPositionFromPoint
			? document.caretPositionFromPoint(middle, y)?.getClientRect()
			: document.caretRangeFromPoint?.(middle, y)?.getClientRects()[0];
	const first = lineAt(top + 1);
	const last = lineAt(bottom - 1);
	const start = first && first.top < top ? first.bottom : top;
	const end = last && last.bottom > bottom ? last.top : bottom;
	if (start >= end || (start === top && end === bottom)) return;
	const rect = content.getBoundingClientRect();
	content.style.clipPath = `inset(${start - rect.top}px 0 ${rect.bottom - end}px)`;
}

// The text is drawn once; after that the Engine's Frames only change the state of the few
// nodes that moved. Nothing about the highlight is reactive state, so playing never
// re-renders this component. Leaving pauses the Engine, like every mode's view.
$effect(() => {
	const current = engine;
	const document = doc;
	if (!pane || !text) return;
	const view = renderPacer(
		pane,
		text,
		document,
		{
			image: m.reader_pacer_image(),
			highlightStart: m.reader_highlight_start(),
			highlightEnd: m.reader_highlight_end(),
		},
		untrack(() => highlights),
	);
	rendered = view;
	const frame: HTMLElement = pane;
	const takeOver = untrack(() => follow);
	// What the mode's follower reads is its own business: only the Engine and the Document
	// make this view start over.
	const stop = takeOver
		? untrack(() => takeOver(view, frame))
		: followCursor(current, view.show);
	// A change of the pane's size, or of the text's with its face or size, moves the current
	// line: put it back in view.
	const content = text;
	const fits = untrack(() => below !== undefined);
	const fitLines = () => showWholeLines(frame, content);
	const observer = new ResizeObserver(() => {
		view.reveal();
		if (fits) fitLines();
	});
	// Clipping a whole book on every scroll event is slow. Paused, wait until the reader
	// stops scrolling; playing, the text moves a line at a time and must not flicker.
	let settled: ReturnType<typeof setTimeout> | undefined;
	const onScroll = () => {
		clearTimeout(settled);
		if (current.playing) {
			fitLines();
			return;
		}
		if (content.style.clipPath) content.style.clipPath = "";
		settled = setTimeout(fitLines, 120);
	};
	if (fits) frame.addEventListener("scroll", onScroll);
	observer.observe(pane);
	observer.observe(text);
	// Playing runs the Engine's listeners here; whatever they read must not restart the view.
	const owns = !untrack(() => still);
	if (owns && untrack(() => autoplay)) untrack(() => current.play());
	return () => {
		if (owns) current.pause();
		observer.disconnect();
		clearTimeout(settled);
		frame.removeEventListener("scroll", onScroll);
		stop();
		if (rendered === view) rendered = undefined;
		view.dispose();
	};
});

// Updating Highlights redraws only the blocks whose slices changed, never the whole view.
$effect(() => {
	const current = highlights;
	rendered?.setHighlights(current);
});
</script>

<div class="page-column pacer" data-page class:with-controls={below !== undefined}>
	{#if stage && textHidden}
		{@render stage()}
	{/if}
	<!-- The pane scrolls, so the keyboard has to reach it (axe: scrollable-region-focusable). -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<section
		class="pane"
		hidden={textHidden}
		data-testid={testid}
		data-surface
		aria-label={label ?? m.reader_pacer_label()}
		data-seekable={seekable ?? (!still && idle ? "word" : undefined)}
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

	.below {
		min-width: 0;
	}

	/* A heavy rule above and below frames the stretch of text, as the stage's track does.
	   The gutter is kept on both sides, so the column stays centred under a scrollbar. */
	.pane {
		min-width: 0;
		height: clamp(16rem, 46vh, 38rem);
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-gutter: stable both-edges;
		border-block: var(--rule-heavy) solid var(--color-ink);
		padding-block: var(--spacing-s-3);
		scroll-behavior: auto;
	}

	/* In the reader the page fills the reading area, playing or paused, in the focus state
	   too, and gives up height before the bars around it do. */
	:global(:root[data-reader]) .pacer {
		display: flex;
		flex-direction: column;
		flex: 1 1 0;
		min-height: 0;
		row-gap: var(--spacing-s-3);
	}

	:global(:root[data-reader]) .pane {
		flex: 1 1 0;
		height: auto;
		min-height: 6rem;
	}

	/* On a short screen a mode's controls scroll in what room there is, rather than cover the
	   bar below. The padding and its margin leave room for a focus ring at the sides. */
	:global(:root[data-reader]) .below {
		flex: 0 1 auto;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding-inline: 6px;
		margin-inline: -6px;
	}

	/* On a short phone the air around the text goes, so one control still shows whole. */
	@media (max-height: 640px) {
		:global(:root[data-reader]) .pacer {
			padding-top: 0;
			row-gap: var(--spacing-s-1);
		}
	}

	/* In Listen the Voice row shares the pane's bottom rule. Leave room to scroll
	   the settings even on a short phone. */
	:global(:root[data-reader]) .with-controls {
		padding-top: 0;
		row-gap: 0;
	}

	/* Listen's One-word view: the word's stage gives way as the text does, so the switch
	   back to the full text stays on screen at 200% text. */
	:global(:root[data-reader]) .with-controls > :global(.stage) {
		min-height: min(7rem, 45%);
	}

	:global(:root[data-reader]) .with-controls .pane {
		min-height: min(10rem, 45%);
		padding-block: clamp(var(--spacing-s-1), 2dvh, var(--spacing-s-2));
	}

	/* One row for Voice below the text leaves less than a whole line on a sideways
	   phone. Give it a column instead, with its own scroll when the settings open. */
	@media (640px <= width < 1000px) and (max-height: 480px) {
		:global(:root[data-reader]) .with-controls {
			flex-direction: row;
			column-gap: var(--spacing-s-2);
		}

		:global(:root[data-reader]) .with-controls .below {
			flex: 0 0 17rem;
			align-self: center;
			max-height: 100%;
		}
	}

	/* A word the reader can tap to go to. */
	.pane[data-seekable] :global([data-state]) {
		cursor: pointer;
	}

	.pane[data-seekable] :global([data-state]:hover) {
		color: var(--color-accent-ink);
	}

	.text {
		position: relative;
		display: grid;
		gap: var(--spacing-s-2);
		max-width: 52ch;
		margin-inline: auto;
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

	/* Highlighted passages: one Theme-derived colour, full ink so read Highlights remain
	   crisp, and visually-hidden boundary cues so screen readers never rely on colour alone. */
	.text :global(mark) {
		background-color: var(--color-highlight);
		color: var(--color-ink);
		box-decoration-break: clone;
		-webkit-box-decoration-break: clone;
	}

	.text :global(mark [data-state="read"]) {
		color: var(--color-ink);
	}

	.text :global(mark[data-highlight-start]::before),
	.text :global(mark[data-highlight-end]::after) {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.text :global(mark[data-highlight-start]::before) {
		content: attr(data-highlight-start);
	}

	.text :global(mark[data-highlight-end]::after) {
		content: attr(data-highlight-end);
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
		margin-inline-start: calc(var(--depth, 0) * 1.5em);
		padding-inline-start: 1.75em;
	}

	.text :global([data-kind="list-item"])::before {
		content: attr(data-marker);
		position: absolute;
		inset-inline-start: 0;
		font-weight: 750;
		font-feature-settings: "tnum";
	}

	.text :global([data-kind="quote"]) {
		padding-inline-start: var(--spacing-s-2);
		border-inline-start: var(--rule-heavy) solid var(--color-ink);
		font-weight: 500;
	}

	.text :global([data-kind="code"]) {
		padding-inline-start: var(--spacing-s-2);
		border-inline-start: 2px solid var(--color-ink);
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
