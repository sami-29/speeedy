<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import FeedbackForm from "./FeedbackForm.svelte";

// The quiet way in to the form. `onopen` lets a page stop what it is doing first, as the
// reader stops reading.
let { onopen }: { onopen?: () => void } = $props();

let open = $state(false);
let button: HTMLButtonElement;

function show() {
	onopen?.();
	open = true;
}

function hide() {
	open = false;
	button.focus();
}
</script>

<button type="button" class="open label" bind:this={button} aria-haspopup="dialog" onclick={show}>
	{m.feedback_open()}
</button>

{#if open}
	<FeedbackForm onclose={hide} />
{/if}

<style>
	.open {
		justify-self: start;
		min-height: 44px;
		text-decoration: underline;
		text-decoration-thickness: 2px;
		text-underline-offset: 0.2em;
		cursor: pointer;
	}

	.open:hover {
		color: var(--color-red-ink);
	}
</style>
