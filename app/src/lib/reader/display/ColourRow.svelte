<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { theme } from "#lib/theme.svelte.ts";

let {
	id,
	label,
	resetLabel,
	value,
	fallback,
	sub = false,
	onchange,
}: {
	id: string;
	label: string;
	/** The accessible name of the button that goes back to the theme's colour. */
	resetLabel: string;
	/** `#rrggbb`, or empty for the theme's colour. */
	value: string;
	/** The custom property that holds the theme's colour, for the swatch. */
	fallback: string;
	sub?: boolean;
	onchange: (value: string) => void;
} = $props();

// The swatch shows the theme's own colour until the reader picks one. A colour field takes
// only a hex value, so it is read from the page, and again when the theme changes.
let themed = $state("#000000");
$effect(() => {
	void theme.family;
	void theme.scheme;
	// The root's theme attributes are set by another effect: read once they are in.
	const frame = requestAnimationFrame(() => {
		const found = getComputedStyle(document.documentElement)
			.getPropertyValue(fallback)
			.trim();
		if (/^#[0-9a-f]{6}$/i.test(found)) themed = found;
	});
	return () => cancelAnimationFrame(frame);
});
</script>

<div class="row" class:sub>
	<label class="label name" for={id}>{label}</label>
	<span class="controls">
		<button
			type="button"
			class="segment border-2 border-ink"
			aria-label={resetLabel}
			disabled={value === ""}
			onclick={() => onchange("")}>{m.reader_theme_colour()}</button
		>
		<input
			{id}
			class="swatch border-2 border-ink bg-paper"
			type="color"
			value={value || themed}
			oninput={(event) => onchange(event.currentTarget.value)}
		/>
	</span>
</div>

<style>
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-1) var(--spacing-s-2);
		min-height: 52px;
		padding-block: var(--spacing-s-1);
		border-bottom: 2px solid var(--color-ink);
	}

	.sub .name {
		padding-inline-start: var(--spacing-s-2);
	}

	.controls {
		display: inline-flex;
		align-items: center;
		gap: var(--spacing-s-1);
		margin-inline-start: auto;
	}

	button:disabled {
		border-color: var(--color-ink-3);
		color: var(--color-ink-3);
		background: transparent;
		cursor: default;
	}

	.swatch {
		width: 44px;
		height: 44px;
		padding: 4px;
		border-radius: var(--radius-control);
		cursor: pointer;
	}

	.swatch::-webkit-color-swatch-wrapper {
		padding: 0;
	}

	.swatch::-webkit-color-swatch {
		border: 0;
		border-radius: max(calc(var(--radius-control) - 4px), 0px);
	}
</style>
