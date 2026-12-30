<script lang="ts">
import type { Frame } from "@speeedy/engine";
import { untrack } from "svelte";
import { MARK_CONTRAST, TEXT_CONTRAST } from "#lib/colour.ts";
import { m } from "#lib/paraglide/messages.js";
import { fitScale } from "./display/fit.ts";
import {
	FADE_MS,
	FLASH_MAX_AROUND_PX,
	FLASH_MAX_FONT_PX,
	fadesIn,
	wordHold,
} from "./display/flash.ts";
import { readableColour, readGround } from "./display/readable.ts";
import { DEFAULT_DISPLAY_SETTINGS, textStyle } from "./display/settings.ts";
import {
	flashParts,
	flashTint,
	peripheralWords,
	type Segment,
	symbolRuns,
} from "./display/word.ts";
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
	aids = DEFAULT_DISPLAY_SETTINGS,
	testPrefix = "",
}: ModeProps & {
	/** Put before the test ids, where the page shows a word that is not the reader's. */
	testPrefix?: string;
} = $props();

// The Frame the Engine starts on is drawn with the page, so a prerendered page already
// shows its word. From the mount on, the handlers below write over it.
const first = untrack(() => {
	const parts = engine.frame && flashParts(engine.frame, aids);
	const text = (segments: readonly Segment[] = []) =>
		segments.map((segment) => segment.text).join("");
	return {
		before: text(parts?.before),
		pivot: text(parts?.pivot),
		after: text(parts?.after),
	};
});

// Paused, the reader can see the word's sentence or the running text in place of the word.
// A text that has not been played yet shows its word: the paused views open on a pause.
let paused = $state(false);
let sentence = $state.raw<PausedSentence | null>(null);
// The start countdown shows its number where the word will be: nothing else is on the stage.
const counting = $derived(count !== null);
const full = $derived(paused && !counting && pauseView === "fulltext");
const inContext = $derived(
	paused && !counting && pauseView === "context" && sentence !== null,
);
// The words around the flash. The paused sentence says the same and takes their place.
const around = $derived(aids.peripheral && !counting && !inContext);

// The colour behind the word. A colour the reader picked is used only while it can be read
// against this, so it is read again whenever the theme, the scheme or the tint changes.
let ground = $state("");
$effect(() => {
	const root = document.documentElement;
	const read = () => {
		ground = readGround(root);
	};
	read();
	const observer = new MutationObserver(read);
	observer.observe(root, {
		attributes: true,
		attributeFilter: ["data-theme", "data-scheme", "data-tint", "style"],
	});
	return () => observer.disconnect();
});

// What the display settings come to on the stage: custom properties the styles below read.
const stageStyle = $derived.by(() => {
	const orp = readableColour(aids.orpColour, ground, MARK_CONTRAST);
	return Object.entries({
		...textStyle(aids),
		"--offset": `${aids.pivotOffset}cqi`,
		"--fade": `${FADE_MS}ms`,
		...(orp && { "--aid-pivot": orp }),
		"--aid-quote":
			readableColour(aids.quoteColour, ground, TEXT_CONTRAST) ||
			"var(--reading-quote)",
		"--aid-aside":
			readableColour(aids.asideColour, ground, TEXT_CONTRAST) ||
			"var(--reading-aside)",
	})
		.map(([name, value]) => `${name}: ${value}`)
		.join("; ");
});

// The word is written straight into these nodes from the engine's frame events.
// Nothing about the word is reactive state, so playing never re-renders the component.
let stage: HTMLElement | undefined;
let track: HTMLElement | undefined;
let word: HTMLElement | undefined;
let before: HTMLElement | undefined;
let pivot: HTMLElement | undefined;
let after: HTMLElement | undefined;
// State, so that the words around are filled in as soon as their rows are on the page.
let wordsBefore = $state<HTMLElement>();
let wordsAfter = $state<HTMLElement>();
let words = "";
// The size a long word is set at so it fits its side of the line, 1 for most words.
let scale = 1;
/** Room kept clear at the screen's edge, in px. */
const EDGE = 8;

/** Text, with any run of block characters or colour emoji in a `.symbol` span. */
function symbols(text: string): Node[] {
	return symbolRuns(text).map(({ text, symbol }) => {
		if (!symbol) return document.createTextNode(text);
		const span = document.createElement("span");
		span.className = "symbol";
		span.textContent = text;
		return span;
	});
}

/** Put a flash's stretches into a node: plain text, with the bold ones in `<b>`. */
function fill(node: HTMLElement | undefined, segments: readonly Segment[]) {
	if (!node) return;
	node.replaceChildren(
		...segments.flatMap(({ text, strong }) => {
			if (!strong) return symbols(text);
			const bold = document.createElement("b");
			bold.replaceChildren(...symbols(text));
			return [bold];
		}),
	);
}

/**
 * The same upper limit applies to every Frame while playing fast. Chunks and words fitted
 * to the stage can be smaller. Return whether the limit changed, without reading layout.
 */
let held = "";
function holdWords(): boolean {
	if (!track) return false;
	const hold = engine.playing
		? wordHold(engine.settings, aids.peripheral)
		: null;
	const next = hold === null ? "" : `${hold}px`;
	if (next === held) return false;
	held = next;
	if (next) {
		track.style.setProperty("--hold", next);
		track.dataset.held = "";
	} else {
		track.style.removeProperty("--hold");
		delete track.dataset.held;
	}
	return true;
}

/**
 * Set the word smaller when a part of it is too long for its side, so the pivot letter
 * stays on the line and no letter runs off the screen. It is measured as drawn, so a face,
 * a size or a screen of any width fits. Nothing to measure while the stage is hidden.
 */
function fitWord() {
	if (!stage || !word || !before || !pivot || !after) return;
	const width = stage.clientWidth;
	if (width === 0) return;
	const at = width * (0.5 + aids.pivotOffset / 100);
	const rtl = word.matches(":dir(rtl)");
	// The CSS build rewrites :dir() to :lang(), but a word can differ from the page.
	word.toggleAttribute("data-rtl", rtl);
	const mark = pivot.getBoundingClientRect();
	const next = fitScale({
		half: Math.min(at, width - at),
		pad: EDGE,
		stage: width,
		chunk: !rtl && word.hasAttribute("data-chunk"),
		scale,
		before: before.getBoundingClientRect().width,
		pivot: mark.width,
		after: after.getBoundingClientRect().width,
	});
	if (rtl) {
		// The joined word has no grid columns. Its pivot's share of the width stays the
		// same when the word shrinks to fit or grows during the flash.
		const box = word.getBoundingClientRect();
		if (box.width) {
			const anchor = (mark.left + mark.width / 2 - box.left) / box.width;
			word.style.setProperty("--anchor", `${anchor * 100}%`);
		}
	}
	if (next === scale) return;
	scale = next;
	if (next === 1) word.style.removeProperty("--fit");
	else word.style.setProperty("--fit", String(next));
}

/**
 * Draw a Frame. The Engine's handlers call this from inside the effect that plays it, so
 * everything it reads is untracked: a setting must never restart that effect.
 */
const show = (frame: Frame) =>
	untrack(() => {
		holdWords();
		const parts = flashParts(frame, aids);
		fill(before, parts.before);
		fill(pivot, parts.pivot);
		fill(after, parts.after);
		if (wordsBefore || wordsAfter) {
			const near = peripheralWords(
				engine.timeline.frames,
				engine.index,
				aids.peripheralCount,
				aids.hidePunctuation,
			);
			if (wordsBefore) wordsBefore.replaceChildren(...symbols(near.before));
			if (wordsAfter) wordsAfter.replaceChildren(...symbols(near.after));
		}
		if (!word) return;
		const tint = flashTint(frame, aids);
		if (tint) word.dataset.tint = tint;
		else delete word.dataset.tint;
		// A chunk of several words is set smaller so it still fits beside the line.
		const next = String(frame.words);
		if (next !== words) {
			words = next;
			word.style.setProperty("--words", next);
			word.toggleAttribute("data-chunk", frame.words > 1);
		}
		fitWord();
	});

// A change of settings, or the rows around the word arriving, redraws the Frame on screen.
// So does the word coming back from under a paused view: it could not be measured there.
$effect(() => {
	void [aids, wordsBefore, wordsAfter, full];
	untrack(() => {
		if (engine.frame) show(engine.frame);
	});
});

// A new width of screen, or the reading face arriving, changes what fits.
$effect(() => {
	if (!stage) return;
	const refit = () => untrack(fitWord);
	const observer = new ResizeObserver(refit);
	observer.observe(stage);
	let live = true;
	void document.fonts?.ready.then(() => {
		if (live) refit();
	});
	return () => {
		live = false;
		observer.disconnect();
	};
});

/**
 * Alternate animation names to restart the fade. When the rows around the word change
 * at speed, less of the flash area is available for the word itself.
 */
function flash() {
	if (!word) return;
	if (!fadesIn(engine.settings, aids.fadeWords)) {
		delete word.dataset.flash;
		return;
	}
	const ceiling =
		held && aids.peripheral ? FLASH_MAX_AROUND_PX : FLASH_MAX_FONT_PX;
	if (Number.parseFloat(getComputedStyle(word).fontSize) > ceiling) {
		delete word.dataset.flash;
		return;
	}
	word.dataset.flash = word.dataset.flash === "a" ? "b" : "a";
}

$effect(() => {
	const current = engine;
	// The handlers run inside the effect when it plays: untrack keeps it off their state.
	const place = () =>
		untrack(() => {
			sentence = current.frame
				? pausedSentence(doc, frameRange(current.frame))
				: null;
		});
	const stops = [
		current.on("frameShown", ({ frame }) => {
			show(frame);
			flash();
		}),
		// A rewind or seek while paused moves the Cursor without a `frameShown`.
		current.on("seek", () => {
			if (current.frame) show(current.frame);
			place();
		}),
		// Playing and stopping take the hold on and off: the word is fitted again at its size.
		current.on("play", () =>
			untrack(() => {
				paused = false;
				if (holdWords() && current.frame) show(current.frame);
			}),
		),
		current.on("pause", () =>
			untrack(() => {
				paused = true;
				if (holdWords() && current.frame) show(current.frame);
				place();
			}),
		),
		current.on("end", () =>
			untrack(() => {
				paused = true;
				if (holdWords() && current.frame) show(current.frame);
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
<section
	class="stage"
	data-testid="{testPrefix}stage"
	data-surface
	aria-label={m.reader_stage_label()}
	hidden={full}
	style={stageStyle}
	bind:this={stage}
>
	<div class="track" bind:this={track}>
		{#if around}
			<p class="around around-before" data-testid="peripheral-before" aria-hidden="true" dir="auto" bind:this={wordsBefore}></p>
		{/if}
		<p
			class="word"
			dir="auto"
			class:counting
			data-testid="{testPrefix}word"
			data-bionic={aids.bionic ? "" : undefined}
			data-guides={aids.orpGuides ? "" : undefined}
			data-unmarked={aids.orpMark ? undefined : ""}
			bind:this={word}
		><span class="side before" data-part="before" bind:this={before}>{first.before}</span><span class="pivot" data-part="pivot" bind:this={pivot}>{first.pivot}</span><span class="side after" data-part="after" bind:this={after}>{first.after}</span></p>
		{#if around}
			<p class="around around-after" data-testid="peripheral-after" aria-hidden="true" dir="auto" bind:this={wordsAfter}></p>
		{/if}
	</div>
	{#if counting}
		<p class="count numeral" data-testid="countdown" role="status">{count}</p>
	{/if}
	{#if inContext && sentence}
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
		seekable="sentence"
		autoplay={false}
		{clock}
		{aids}
		testid="paused-text"
		label={m.reader_paused_text_label()}
	/>
{/if}

<style>
	/* The pivot letter sits on the stage's centre line, or the pivot offset from it. The offset
	   is in cqi, a share of the stage's width, wherever it is used. */
	.stage {
		position: relative;
		display: flex;
		align-items: center;
		min-height: 36vh;
		flex: 1 1 0;
		overflow-x: clip;
		container-type: inline-size;
		/* Where the pivot letter is, and the box centred on it that stays on the stage: a word
		   too wide for its side grows its column and moves off the line, rather than run off
		   the screen. With no offset the box is the whole stage. */
		--at: calc(50cqi + var(--offset, 0cqi));
		--half: min(var(--at), calc(100cqi - var(--at)));
		--start: calc(var(--at) - var(--half));
	}

	/* In the reader the stage fills the reading area and gives up height before the bars
	   around it do, never covering the controls on a short phone. */
	:global(:root[data-reader]) .stage {
		min-height: min(7rem, 100%);
	}

	/* Keep the line and both ticks (0.34em each) inside a sideways phone's stage.
	   Apply the width fit to this size, so each measurement still scales linearly. */
	@media (640px <= width < 1000px) and (max-height: 480px) {
		:global(:root[data-reader]) .stage {
			container-type: size;
		}

		:global(:root[data-reader]) .word {
			--stage-limit: calc((100cqh - var(--context-room, 0px)) / (var(--aid-line-height, 1.1) + 0.68));
		}

		/* Reserve a line on both sides so the word stays centred. */
		.stage:has(.around, .context) {
			--context-room: 3rem;
		}

		.stage .around {
			--around-one: 1rem;
			--around-size: 1rem;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}

		.stage .context {
			bottom: 0;
			font-size: 1rem;
			-webkit-line-clamp: 1;
			line-clamp: 1;
		}
	}

	.track {
		position: relative;
		flex: 1;
		min-width: 0;
	}

	/* A box centred on the line, with the pivot letter in the middle column. One word takes
	   the last one's place: only a Theme with a flash animates it.
	   `pre`, not `nowrap`: in a chunk the gap between words can start the after part
	   ("a" | " book"), and nowrap drops a space at the edge of a grid cell. Keep the three
	   spans on one line in the markup: with `pre`, whitespace between them is a grid item. */
	.word {
		position: relative;
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		width: calc(2 * var(--half));
		margin: 0 0 0 var(--start);
		font-family: var(--aid-font, var(--font-word));
		/* A theme's word face can run wider than Archivo; --word-scale evens it out. */
		/* --fit sets a word too long for its side smaller (fitWord() above). */
		--word-one: calc(
			clamp(2.25rem, 1rem + 5.5vw, 5.5rem) * var(--word-scale, 1) * var(--aid-size, 1)
		);
		/* While playing fast a word is held at --hold (holdWords() above); a chunk is set
		   smaller from that. Keep the formula in step with wordPx() in display/flash.ts. */
		--word-size: calc(
			min(var(--word-one), var(--hold, var(--word-one))) /
				(1 + (var(--words, 1) - 1) * 0.45)
		);
		font-size: calc(min(var(--word-size), var(--stage-limit, var(--word-size))) * var(--fit, 1));
		font-weight: var(--aid-weight, 600);
		font-variation-settings: "wdth" 100;
		/* Chrome on Linux rounds each letter to a whole pixel, so a word measured a different
		   width at each size and fitWord() set it a little off. This keeps widths exact. */
		text-rendering: geometricPrecision;
		line-height: var(--aid-line-height, 1.1);
		letter-spacing: var(--aid-spacing, 0em);
		word-spacing: var(--aid-word-spacing, normal);
		/* The spacing trails each letter, the pivot too: half of it back centres the letter. */
		translate: calc(var(--aid-spacing, 0em) / 2) 0;
		white-space: pre;
	}

	/* 1.x's flash, where the Theme names one (app.css). The box is centred on the line, so
	   the pivot letter holds still while the word grows to size. */
	.word:global([data-flash]) {
		animation-duration: var(--fade);
		animation-timing-function: ease;
	}

	.word:global([data-flash="a"]) {
		animation-name: var(--flash-a);
	}

	.word:global([data-flash="b"]) {
		animation-name: var(--flash-b);
	}

	/* Bionic: the first letters of each word heavier, the rest lighter. */
	.word[data-bionic] {
		font-weight: clamp(300, calc(var(--aid-weight, 600) - 200), 600);
	}

	.word :global(b) {
		font-weight: min(900, calc(var(--aid-weight, 600) + 200));
	}

	/* Block characters and colour emoji fill their whole cell, so while words are held they
	   are set at half the size of the letters beside them (measured in ticket 141). */
	.track:global([data-held]) :global(.symbol) {
		font-size: 0.5em;
	}

	.word:global([data-tint="quote"]) {
		color: var(--aid-quote);
	}

	.word:global([data-tint="aside"]) {
		color: var(--aid-aside);
	}

	/* A chunk is wide, and its after part (" workplace.") often outgrows the right column,
	   which moves the pivot off the line. So a chunk's box runs to the stage's right edge,
	   and the after part also spans the fourth column, the stage beyond the old box. While
	   the chunk fits the stage, both outer columns stay equal and the pivot stays on the
	   line. When it doesn't, the after column grows past half and the pivot moves left, as
	   on a single word, so no letter is cut off while the chunk fits the screen. A single
	   word keeps the old box: it has no gap between words to show, and its drift on
	   narrow screens predates this rule. */
	.word:global([data-chunk]) {
		width: calc(100cqi - var(--start));
		grid-template-columns: 1fr auto 1fr calc(100cqi - var(--start) - 2 * var(--half));
	}

	/* An item that spans a flexible column has no automatic minimum, so give it one. */
	.word:global([data-chunk]) .after {
		grid-column: 3 / 5;
		min-width: max-content;
	}

	/* Keep all three spans in one line of text so the browser shapes Arabic across the
	   colour changes. Measure from the right edge for the reader's offset. */
	.word:global([data-rtl]) {
		display: block;
		/* WebKit's monospace fallback gives Arabic letters fixed, separate cells. */
		font-family: Arial, sans-serif;
		width: max-content;
		margin-left: calc(100cqi - var(--at));
		translate: calc(-1 * var(--anchor, 50%)) 0;
		transform-origin: var(--anchor, 50%) center;
	}

	/* The number stands where the word will be, so the word keeps its room and does not shift. */
	.word.counting {
		visibility: hidden;
	}

	.count {
		position: absolute;
		inset-block: 0;
		left: var(--start);
		display: grid;
		place-items: center;
		width: calc(2 * var(--half));
		margin: 0;
		font-size: clamp(4rem, 2rem + 8vw, 8rem);
		line-height: 1;
		/* In the pivot's red: it stands where the pivot letter will. */
		color: var(--color-red);
	}

	.before {
		justify-self: end;
	}

	.after {
		justify-self: start;
	}

	.pivot {
		position: relative;
		color: var(--aid-pivot, var(--color-red));
	}

	.word[data-unmarked] .pivot {
		color: inherit;
	}

	/* Guide marks, as in 1.x: a short red tick above the letter and one below it, in the
	   reader's pivot colour if they picked one. Neither touches the letter. */
	/* In WebKit even an absolutely positioned tick inside the line breaks joining. */
	.word[data-guides]:not([data-rtl]) .pivot::before,
	.word[data-guides]:not([data-rtl]) .pivot::after,
	.word[data-guides]:global([data-rtl])::before,
	.word[data-guides]:global([data-rtl])::after {
		content: "";
		position: absolute;
		left: calc(50% - var(--aid-spacing, 0em) / 2 - 1px);
		width: 2px;
		height: 0.28em;
		background: var(--aid-pivot, var(--color-red));
	}

	.word[data-guides]:global([data-rtl])::before,
	.word[data-guides]:global([data-rtl])::after {
		left: calc(var(--anchor, 50%) - 1px);
	}

	.word[data-guides] .pivot::before,
	.word[data-guides]:global([data-rtl])::before {
		bottom: calc(100% + 0.06em);
	}

	.word[data-guides] .pivot::after,
	.word[data-guides]:global([data-rtl])::after {
		top: calc(100% + 0.06em);
	}

	/* The words around: those read end at the pivot line from the left, above; those to come
	   start from it, below. Neither crosses it, and neither moves the word. With the line
	   near an edge they keep a few words' width and stay on screen instead. */
	.around {
		position: absolute;
		margin: 0;
		font-family: var(--aid-font, var(--font-word));
		--around-one: clamp(1rem, 0.85rem + 0.6vw, 1.75rem);
		--around-size: calc(var(--around-one) * var(--aid-size, 1));
		font-size: var(--around-size);
		font-weight: 500;
		letter-spacing: var(--aid-spacing, 0em);
		line-height: 1.3;
		color: var(--color-ink-3);
	}

	/* While words are held, the words around are no larger than at 100% text size. */
	.track:global([data-held]) .around {
		font-size: min(var(--around-size), var(--around-one));
	}

	.around-before {
		bottom: calc(100% + 0.3em);
		left: var(--spacing-gutter);
		width: max(calc(var(--at) - var(--spacing-gutter) - var(--spacing-s-1)), 7em);
		text-align: right;
	}

	.around-after {
		top: calc(100% + 0.3em);
		left: min(
			calc(var(--at) + var(--spacing-s-1)),
			calc(100cqi - var(--spacing-gutter) - 7em)
		);
		right: var(--spacing-gutter);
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
