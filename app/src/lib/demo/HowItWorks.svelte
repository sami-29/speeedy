<script lang="ts">
import { createEngine, createTimerClock } from "@speeedy/engine";
import { m } from "#lib/paraglide/messages.js";
import DemoStage from "./DemoStage.svelte";
import { ORP_SAMPLE, ORP_WORDS } from "./sample.ts";

// "How it works": the marked letter, shown on words a visitor picks. Nothing plays.
const clock = createTimerClock();
const engine = createEngine({ clock, document: ORP_SAMPLE, language: "en" });

let picked = $state(0);

function pick(index: number) {
	picked = index;
	const frame = engine.timeline.frames[index];
	if (frame) engine.seek(frame.position);
}
</script>

<section class="page-column pb-s-6" data-testid="how-it-works" aria-labelledby="how-title">
	<h2 id="how-title" class="title rule-heavy pt-s-4">{m.orp_title()}</h2>
	<p class="max-w-[48ch]">{m.orp_lead()}</p>
	<div class="grid max-w-[40rem] gap-s-2">
		<div class="speeedy-look">
			<DemoStage {engine} doc={ORP_SAMPLE} {clock} testPrefix="orp-" />
		</div>
		<p class="caption text-ink-2" id="how-pick">{m.orp_pick()}</p>
		<div class="flex flex-wrap gap-s-1" role="group" aria-labelledby="how-pick">
			{#each ORP_WORDS as word, index (word)}
				<button
					type="button"
					class="segment border-2 border-ink"
					aria-pressed={picked === index}
					onclick={() => pick(index)}>{word}</button
				>
			{/each}
		</div>
	</div>
</section>
