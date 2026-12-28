<script lang="ts">
import type { Document, Position } from "@speeedy/contracts";
import type { Engine } from "@speeedy/engine";
import { progressSeeker, progressTracker } from "#lib/library/progress.ts";
import { m } from "#lib/paraglide/messages.js";
import {
	type Chapter,
	chapterAt,
	progressForKey,
	progressFromPointer,
} from "./navigation.ts";

/**
 * 1.x's seek bar across the top of the reader: a 4px line that fills as the text is read,
 * and grows to 10px with a thumb under the pointer, on keyboard focus and while a finger is
 * on it. A press or a drag anywhere on it, or the slider keys, move the reader there.
 */
let {
	engine,
	doc: source,
	beforeSeek,
	chapters,
}: {
	engine: Engine;
	beforeSeek: () => void;
	doc: Document;
	chapters: readonly Chapter[];
} = $props();

const track = $derived(progressTracker(source));
const seek = $derived(progressSeeker(source));

// The fill moves from the Engine's frame events without going through the framework, so
// reading never re-renders this component. Only the whole percent and the chapter are
// state: they change a few hundred times over a whole text.
let bar: HTMLElement | undefined;
let share = 0;
let percent = $state(0);
let chapter = $state(-1);
// A press or a finger on the bar: it stays open until it is lifted.
let pointer = $state<number>();
let resume = false;
const held = $derived(pointer !== undefined);
// Set while this component moves the Engine, so the move is not read back as the Engine's.
let moving = false;
let shownAt = -1;

function show(value: number, position: Position) {
	share = value;
	// A tenth of a percent at a time: finer is under a pixel.
	const tenths = Math.round(value * 1000);
	if (bar && tenths !== shownAt) {
		shownAt = tenths;
		bar.style.setProperty("--read", `${tenths / 10}%`);
	}
	percent = Math.round(value * 100);
	chapter = chapterAt(chapters, position);
}

$effect(() => {
	const current = engine;
	const where = track;
	const stops = [
		current.on("frameShown", ({ position }) => show(where(position), position)),
		current.on("seek", ({ position }) => {
			if (!moving) show(where(position), position);
		}),
	];
	if (current.position) show(where(current.position), current.position);
	return () => {
		for (const stop of stops) stop();
	};
});

function seekTo(value: number) {
	const position = seek(value);
	moving = true;
	try {
		engine.seek(position);
	} finally {
		moving = false;
	}
	show(value, position);
}

const valueText = $derived(
	chapters[chapter]
		? m.reader_progress_text_chapter({
				percent,
				chapter: chapters[chapter].title,
			})
		: m.reader_progress_text({ percent }),
);

function onKeydown(event: KeyboardEvent) {
	const next = progressForKey(event, share);
	if (next === undefined) return;
	event.preventDefault();
	beforeSeek();
	seekTo(next);
}

function fromPointer(event: PointerEvent): number {
	const box = bar?.getBoundingClientRect();
	return box ? progressFromPointer(event.clientX, box.left, box.width) : 0;
}

function onPointerDown(event: PointerEvent) {
	if (held || event.button !== 0 || !event.isPrimary) return;
	pointer = event.pointerId;
	resume = engine.playing;
	if (resume) engine.pause();
	beforeSeek();
	(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
	seekTo(fromPointer(event));
}

function onPointerMove(event: PointerEvent) {
	if (pointer === event.pointerId) seekTo(fromPointer(event));
}

function release(event: PointerEvent) {
	if (pointer !== event.pointerId) return;
	pointer = undefined;
	const target = event.currentTarget as HTMLElement;
	if (target.hasPointerCapture(event.pointerId)) {
		target.releasePointerCapture(event.pointerId);
	}
	if (resume) engine.play();
}

/** Where each chapter after the first starts along the bar. */
const starts = $derived(
	chapters
		.map((each) => track(each.position))
		.filter((value) => value > 0 && value < 1),
);
</script>

<!-- The row keeps the open bar's height, so opening it never moves what is under it. -->
<div class="row">
	<div
		bind:this={bar}
		class="bar"
		data-held={held ? "" : undefined}
		data-chrome
		data-testid="seek-bar"
		role="slider"
		tabindex="0"
		aria-label={m.reader_progress_label()}
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuenow={percent}
		aria-valuetext={valueText}
		onkeydown={onKeydown}
		onpointerdown={onPointerDown}
		onpointermove={onPointerMove}
		onpointerup={release}
		onpointercancel={release}
		onlostpointercapture={release}
	>
		<span class="fill" aria-hidden="true"></span>
		{#each starts as value, i (i)}
			<span class="start" aria-hidden="true" style:left="{value * 100}%"></span>
		{/each}
		<span class="thumb" aria-hidden="true" data-testid="seek-thumb"></span>
	</div>
</div>

<style>
	.row {
		height: 10px;
	}

	.bar {
		position: relative;
		height: 4px;
		background: var(--color-paper-2);
		cursor: pointer;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		transition: height var(--motion-quick) var(--motion-ease);
	}

	/* A finger needs more than 4px to land on: the bar takes presses a little above and
	   below its line. */
	.bar::before {
		content: "";
		position: absolute;
		inset: -10px 0 auto;
		height: 24px;
	}

	.bar:hover,
	.bar:focus-visible,
	.bar[data-held] {
		height: 10px;
	}

	.bar:focus-visible {
		outline: 2px solid var(--color-accent-ink);
		outline-offset: 2px;
	}

	.fill {
		position: absolute;
		inset-block: 0;
		left: 0;
		width: var(--read, 0%);
		background: var(--color-accent);
		pointer-events: none;
	}

	/* Hidden in the focus state but still in layout: a moving fill would lay out the page
	   again and again behind the words. */
	:global(:root[data-focus="on"]) .fill {
		display: none;
	}

	/* Where a chapter starts: a notch of the ground in the line. */
	.start {
		position: absolute;
		inset-block: 0;
		width: 2px;
		margin-left: -1px;
		background: var(--color-paper);
		pointer-events: none;
	}

	.thumb {
		display: none;
		position: absolute;
		top: 50%;
		/* Kept whole on screen at either end, so it never makes the page scroll sideways. */
		left: clamp(7px, var(--read, 0%), calc(100% - 7px));
		width: 14px;
		height: 14px;
		margin: -7px 0 0 -7px;
		border-radius: 50%;
		background: var(--color-accent);
		box-shadow: 0 0 0 2px var(--color-paper);
		pointer-events: none;
	}

	.bar:hover .thumb,
	.bar:focus-visible .thumb,
	.bar[data-held] .thumb {
		display: block;
	}
</style>
