<script lang="ts">
import Icon from "#lib/Icon.svelte";
import { m } from "#lib/paraglide/messages.js";
import Tooltip from "#lib/Tooltip.svelte";
import FeedbackForm from "./FeedbackForm.svelte";

// The quiet way in to the form. `onopen` lets a page stop what it is doing first, as the
// reader stops reading.
let { onopen, icon = false }: { onopen?: () => void; icon?: boolean } =
	$props();

let open = $state(false);
let button = $state<HTMLButtonElement>();

function show() {
	onopen?.();
	open = true;
}

function hide() {
	open = false;
	button?.focus();
}
</script>

{#if icon}
	<button
		type="button"
		class="icon-button tooltip-trigger"
		bind:this={button}
		aria-label={m.feedback_open()}
		aria-haspopup="dialog"
		onclick={show}
	>
		<Icon name="feedback" />
		<Tooltip text={m.feedback_open()} side="top" align="end" />
	</button>
{:else}
	<button type="button" class="open label" bind:this={button} aria-haspopup="dialog" onclick={show}>
		{m.feedback_open()}
	</button>
{/if}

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

	:global(footer) .open {
		font: inherit;
		color: var(--link-color);
	}

	.open:hover {
		color: var(--color-red-ink);
	}

	.icon-button {
		display: inline-grid;
		place-items: center;
		width: 44px;
		min-width: 44px;
		height: 44px;
		border-radius: var(--radius-control);
		color: var(--color-ink-2);
		cursor: pointer;
		transition: background-color var(--motion-quick) var(--motion-ease);
	}

	.icon-button:hover {
		background: var(--color-paper-2);
		color: var(--color-ink);
	}
</style>
