<script lang="ts">
import { createEngine, createTimerClock } from "@speeedy/engine";
import { onMount } from "svelte";
import Icon from "#lib/Icon.svelte";
import { m } from "#lib/paraglide/messages.js";
import DemoStage from "./DemoStage.svelte";
import { LOOP_SAMPLE } from "./sample.ts";

// The live word demo: a short sample looping on the Engine's own timer Clock, silently.
// The page arrives with its first word drawn. Under reduced motion it stays on that word.
const clock = createTimerClock();
const engine = createEngine({
	clock,
	document: LOOP_SAMPLE,
	language: "en",
	settings: { wpm: 300 },
});

/** False until the page runs, and for a reader who asked for less motion. */
let moves = $state(false);
let playing = $state(false);

onMount(() => {
	const stops = [
		engine.on("play", () => (playing = true)),
		engine.on("pause", () => (playing = false)),
		// Round again. The stage listens first, so it is playing again once this returns.
		engine.on("end", () => engine.play()),
	];
	const less = window.matchMedia("(prefers-reduced-motion: reduce)");
	const follow = () => {
		moves = !less.matches;
		if (moves) {
			engine.play();
		} else {
			engine.pause();
			engine.seek({ block: 0, offset: 0 });
		}
	};
	follow();
	less.addEventListener("change", follow);
	return () => {
		less.removeEventListener("change", follow);
		for (const stop of stops) stop();
		engine.pause();
	};
});
</script>

<div class="speeedy-look live" data-testid="live-demo">
	<DemoStage {engine} doc={LOOP_SAMPLE} {clock} testPrefix="demo-" />
	{#if moves}
		<button
			type="button"
			aria-label={playing ? m.demo_pause() : m.demo_play()}
			onclick={() => (playing ? engine.pause() : engine.play())}
		>
			<Icon name={playing ? "pause" : "play"} size={16} />
		</button>
	{/if}
</div>

<style>
	.live {
		position: relative;
	}

	button {
		position: absolute;
		right: 0;
		bottom: 0;
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: var(--radius-control);
		color: var(--color-ink-3);
		cursor: pointer;
	}

	button:hover {
		color: var(--color-ink);
	}
</style>
