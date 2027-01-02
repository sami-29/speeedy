<script lang="ts">
import { untrack } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { fadesIn, wordHold } from "./display/flash.ts";
import { DEFAULT_DISPLAY_SETTINGS } from "./display/settings.ts";
import { peripheralWords } from "./display/word.ts";
import type { ModeProps } from "./modes.ts";
import PacerView from "./PacerView.svelte";
import { frameRange } from "./pacer/follow.ts";
import { type PausedSentence, pausedSentence } from "./paused.ts";
import WordStage from "./WordStage.svelte";

let {
	engine,
	doc,
	highlights = [],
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
const first = untrack(() => engine.frame);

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

// Not state: reading it inside the Engine's effect must never restart that effect.
let stage: WordStage | undefined;

/** While playing fast, every Frame is held to the same upper limit. */
const hold = () =>
	engine.playing ? wordHold(engine.settings, aids.peripheral) : null;

const nearby = () =>
	peripheralWords(
		engine.timeline.frames,
		engine.index,
		aids.peripheralCount,
		aids.hidePunctuation,
	);

// A change of settings redraws the Frame on screen.
$effect(() => {
	void aids;
	untrack(() => {
		if (engine.frame) stage?.show(engine.frame);
	});
});

$effect(() => {
	const current = engine;
	// The handlers run inside the effect when it plays: untrack keeps it off their state.
	const place = () =>
		untrack(() => {
			sentence = current.frame
				? pausedSentence(doc, frameRange(current.frame))
				: null;
		});
	// Playing and stopping take the hold on and off: the word is fitted again at its size.
	const rehold = () => {
		if (stage?.rehold() && current.frame) stage.show(current.frame);
	};
	const stopped = () =>
		untrack(() => {
			paused = true;
			rehold();
			place();
		});
	const stops = [
		current.on("frameShown", ({ frame }) => {
			stage?.show(frame);
			stage?.flash(untrack(() => fadesIn(current.settings, aids.fadeWords)));
		}),
		// A rewind or seek while paused moves the Cursor without a `frameShown`.
		current.on("seek", () => {
			if (current.frame) stage?.show(current.frame);
			place();
		}),
		current.on("play", () =>
			untrack(() => {
				paused = false;
				rehold();
			}),
		),
		current.on("pause", stopped),
		current.on("end", stopped),
	];
	if (current.frame) stage?.show(current.frame);
	place();
	if (autoplay) current.play();
	return () => {
		current.pause();
		for (const stop of stops) stop();
	};
});
</script>

<WordStage
	bind:this={stage}
	{first}
	{aids}
	{around}
	{nearby}
	{hold}
	{count}
	sentence={inContext ? sentence : null}
	hidden={full}
	{testPrefix}
/>
{#if full}
	<PacerView
		{engine}
		{doc}
		{highlights}
		still
		seekable="sentence"
		autoplay={false}
		{clock}
		{aids}
		testid="paused-text"
		label={m.reader_paused_text_label()}
	/>
{/if}
