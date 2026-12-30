<script lang="ts">
import { untrack } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { DEFAULT_DISPLAY_SETTINGS, textStyle } from "./display/settings.ts";
import type { ModeProps } from "./modes.ts";
import { renderTicker, watchLayout } from "./ticker/dom.ts";
import { followClock } from "./ticker/follow.ts";

let {
	engine,
	clock,
	autoplay = true,
	aids = DEFAULT_DISPLAY_SETTINGS,
}: ModeProps = $props();

// The face, size and spacing the reader picked, as custom properties for the styles below.
const textVars = $derived(
	Object.entries(textStyle(aids))
		.map(([name, value]) => `${name}: ${value}`)
		.join("; "),
);

let band: HTMLElement | undefined;
let strip: HTMLElement | undefined;
let probe: HTMLElement | undefined;

// The line is drawn by writing to its own nodes: playing never re-renders this component.
// Only the Engine's Clock moves it. Leaving pauses the Engine, like every mode's view.
$effect(() => {
	const current = engine;
	if (!band || !strip || !probe) return;
	const view = renderTicker(band, strip, () => current.timeline.frames);
	// Step from word to word so the line stays crisp and readable at any speed.
	const still = true;
	const stop = followClock(
		current,
		untrack(() => clock),
		view.draw,
		{ still },
	);
	const unwatch = watchLayout(band, probe, view.relayout);
	if (untrack(() => autoplay)) untrack(() => current.play());
	return () => {
		current.pause();
		unwatch();
		stop();
		view.dispose();
	};
});
</script>

<section
	class="stage"
	data-testid="ticker"
	data-surface
	aria-label={m.reader_ticker_label()}
	style={textVars}
>
	<div class="band" data-testid="ticker-band" bind:this={band}>
		<span class="probe" aria-hidden="true" bind:this={probe}>Speed reading 0123456789</span>
		<div class="strip" data-testid="ticker-strip" bind:this={strip}></div>
	</div>
</section>

<style>
	/* As tall as RSVP's stage, so switching between the two does not move the controls. */
	.stage {
		position: relative;
		display: flex;
		flex-direction: column;
		justify-content: center;
		min-width: 0;
		min-height: 36vh;
	}

	/* In the reader it fills the reading area, as RSVP's stage does. */
	:global(:root[data-reader]) .stage {
		flex: 1 1 0;
		min-height: 5rem;
	}

	/* The reading line, where each word starts: left of centre, so more of the text ahead
	   is on screen. */
	.stage::before,
	.stage::after {
		content: "";
		position: relative;
		height: 12px;
		left: 35%;
		width: 3px;
		background: var(--color-red);
	}

	/* One line of text, clipped at the sides of the screen, so it never scrolls the page. */
	.band {
		position: relative;
		flex: none;
		width: 100%;
		height: 2em;
		overflow: clip;
		/* Match the reading ground, including any tint, over the page texture. */
		background-color: var(--color-paper);
		background-image: linear-gradient(
			var(--tint-ground, transparent),
			var(--tint-ground, transparent)
		);
		font-family: var(--aid-font, var(--font-word));
		--band-size: calc(
			clamp(2rem, 1.2rem + 3.2vw, 4rem) * var(--word-scale, 1) *
				var(--aid-size, 1)
		);
		font-size: var(--band-size);
		font-weight: 600;
		line-height: 1.4;
		letter-spacing: var(--aid-spacing, normal);
		word-spacing: var(--aid-word-spacing, normal);
		white-space: nowrap;
	}

	/* The band is two em tall, between two 12px ticks. */
	@media (640px <= width < 1000px) and (max-height: 480px) {
		:global(:root[data-reader]) .stage {
			container-type: size;
		}

		:global(:root[data-reader]) .band {
			font-size: min(var(--band-size), 50cqh - 12px);
		}
	}

	/* A sample in the line's own style: it changes size when the face or size does. */
	.probe {
		position: absolute;
		visibility: hidden;
	}

	/* A point on the reading line that the words hang from. Playing moves it by transform
	   alone, so the browser lays nothing out. No transition, ever: the Engine's Clock is the
	   only thing that times it, and the reduced-motion rule's short transition would leave
	   it a frame behind its words. */
	.strip {
		position: absolute;
		inset-block: 0;
		left: calc(35% + 1.5px);
		width: 0;
		will-change: transform;
		transition: none;
	}

	.strip :global(.run) {
		position: absolute;
		top: 0.3em;
		width: max-content;
	}

	.strip :global(.run > span) {
		display: inline-block;
		margin-inline-end: 0.4em;
		white-space: pre;
	}

	/* A new paragraph stands apart. */
	.strip :global(.run > [data-paragraph]) {
		margin-inline-start: 1.2em;
	}

	/* As in Pacer: read words are faint, the word ahead is plain ink, and the current one
	   has the vermilion underline. Only colour and an inset shadow change. */
	.strip :global([data-state="read"]) {
		color: var(--color-ink-3);
	}

	.strip :global([data-state="now"]) {
		box-shadow: inset 0 -4px 0 var(--color-red);
	}
</style>
