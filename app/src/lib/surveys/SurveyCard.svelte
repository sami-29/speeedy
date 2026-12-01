<script lang="ts">
import type { MicroSurvey } from "@speeedy/contracts";
import { onMount, tick } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { onSessionSaved } from "#lib/stats/saved.ts";
import { SURVEY_COPY } from "./copy.ts";
import { surveys } from "./instance.ts";

// One question on a quiet screen. It is a row of the page's poster, never a popup, and it
// is only mounted where no text is being read.

const uid = $props.id();
const controller = surveys();

let current = $state<MicroSurvey | null>(controller.current());
let thanked = $state(false);
let thanks = $state<HTMLElement>();

const copy = $derived(current ? SURVEY_COPY[current] : undefined);

onMount(() => {
	const stop = controller.subscribe(() => {
		current = controller.current();
		// A new question takes the place of the last one's thanks for good.
		if (current) thanked = false;
	});
	const stopSaved = onSessionSaved(() => void controller.check());
	current = controller.current();
	void controller.check();
	return () => {
		stop();
		stopSaved();
	};
});

async function answer(value: string) {
	thanked = true;
	controller.answer(value);
	await tick();
	thanks?.focus();
}
</script>

{#if copy}
	<section class="survey" data-testid="survey" aria-labelledby="{uid}-question">
		<h2 class="title poster-head" id="{uid}-question">{copy.question()}</h2>
		<div class="rule-heavy pt-s-2">
			<div role="group" aria-labelledby="{uid}-question" class="flex flex-wrap gap-s-1">
				{#each copy.choices as choice (choice.value)}
					<button type="button" class="segment border-2 border-ink" onclick={() => answer(choice.value)}>
						{choice.label()}
					</button>
				{/each}
			</div>
			<p class="caption mt-s-2 text-ink-2">{m.survey_note()}</p>
			<div class="mt-s-1 flex flex-wrap gap-x-s-3">
				<button type="button" class="quiet label" onclick={controller.dismiss}>{m.survey_dismiss()}</button>
				<button type="button" class="quiet label" onclick={controller.stop}>{m.survey_stop()}</button>
			</div>
		</div>
	</section>
{:else if thanked}
	<section class="survey" data-testid="survey">
		<p class="thanks label rule-heavy pt-s-2" role="status" tabindex="-1" bind:this={thanks}>
			{m.survey_thanks()}
		</p>
	</section>
{/if}

<style>
	/* A row of the poster it sits in: question against the axis, answers after it. */
	.survey {
		display: grid;
		grid-column: 1 / -1;
		grid-template-columns: subgrid;
		row-gap: var(--spacing-s-2);
	}

	/* The thanks has no question beside it, so it keeps to the content column by itself. */
	@media (min-width: 861px) {
		.thanks {
			grid-column: 2;
		}
	}

	.quiet {
		min-height: 44px;
		text-decoration: underline;
		text-decoration-thickness: 2px;
		text-underline-offset: 0.2em;
		cursor: pointer;
	}

	.quiet:hover {
		color: var(--color-red-ink);
	}
</style>
