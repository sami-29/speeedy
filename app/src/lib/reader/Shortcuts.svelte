<script lang="ts">
import Icon from "#lib/Icon.svelte";
import { m } from "#lib/paraglide/messages.js";
import Tooltip from "#lib/Tooltip.svelte";
import { shortcutName } from "./copy.ts";
import { SHORTCUTS } from "./shortcuts.ts";

let { open = $bindable(false) }: { open?: boolean } = $props();
</script>

<button
	type="button"
	class="tool tooltip-trigger"
	aria-label={m.reader_shortcuts()}
	aria-expanded={open}
	aria-controls="shortcut-list"
	onclick={() => (open = !open)}
>
	<Icon name="help" />
	<Tooltip text={m.reader_shortcuts()} side="bottom" align="end" />
</button>

<!-- It scrolls on a short screen, so the keyboard has to reach it (axe: scrollable-region-focusable). -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<ul id="shortcut-list" class="list" aria-label={m.reader_shortcuts()} hidden={!open} tabindex="0">
	{#each SHORTCUTS as shortcut (shortcut.id)}
		<li class="item">
			<span class="keys">
				{#each shortcut.keys as key (key)}
					<kbd class="key">{key}</kbd>
				{/each}
			</span>
			<span>{shortcutName(shortcut.id)}</span>
		</li>
	{/each}
</ul>

<style>
	/* Dropped over the page under the reader's top bar, so opening it moves nothing. */
	.list {
		position: absolute;
		top: 100%;
		right: var(--spacing-gutter);
		z-index: 20;
		width: min(28rem, calc(100vw - 2 * var(--spacing-gutter)));
		max-height: min(32rem, 70dvh);
		margin: 0;
		padding: 0 var(--spacing-s-2);
		overflow-y: auto;
		list-style: none;
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		background: var(--color-paper);
		color: var(--color-ink);
	}

	.list[hidden] {
		display: none;
	}

	.item {
		display: grid;
		grid-template-columns: minmax(7.5rem, 11rem) minmax(0, 1fr);
		align-items: center;
		column-gap: var(--spacing-s-2);
		min-height: 44px;
		border-bottom: 2px solid var(--color-rule);
		font-weight: 600;
	}

	.keys {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.key {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 28px;
		min-height: 28px;
		padding-inline: 6px;
		border: 2px solid var(--color-ink);
		font-family: inherit;
		font-size: 0.9375rem;
		font-weight: 750;
	}
</style>
