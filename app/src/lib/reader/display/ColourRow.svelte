<script lang="ts">
import { isHexColour } from "@speeedy/contracts/custom-theme";
import { m } from "#lib/paraglide/messages.js";
import { theme } from "#lib/theme.svelte.ts";

let {
	id,
	label,
	resetLabel,
	value,
	fallback,
	sub = false,
	hex = false,
	note,
	onchange,
}: {
	id: string;
	label: string;
	/** The accessible name of the button that goes back to the theme's colour. */
	resetLabel: string;
	/** `#rrggbb`, or empty for the theme's colour. */
	value: string;
	/** A theme custom property, or the starting colour itself in the editor. */
	fallback: string;
	sub?: boolean;
	hex?: boolean;
	note?: string;
	onchange: (value: string) => void;
} = $props();

let invalid = $state<string>();
function change(next: string) {
	invalid = undefined;
	onchange(next);
}

// Reader settings use the computed theme colour until the reader picks one.
let themed = $state("#000000");
$effect(() => {
	if (hex) return;
	void theme.family;
	void theme.scheme;
	void theme.colours;
	// The root's theme attributes are set by another effect: read once they are in.
	const frame = requestAnimationFrame(() => {
		const found = getComputedStyle(document.documentElement)
			.getPropertyValue(fallback)
			.trim();
		if (isHexColour(found)) themed = found;
	});
	return () => cancelAnimationFrame(frame);
});
</script>

<div class="row" class:sub class:hex>
	<label class="label name" for={id}>{label}</label>
	<span class="controls">
		<button
			type="button"
			class="segment border-2 border-ink"
			aria-label={resetLabel}
			disabled={value === "" && invalid === undefined}
			onclick={() => change("")}>{hex ? m.theme_reset_button() : m.reader_theme_colour()}</button
		>
		<input
			{id}
			class="swatch border-2 border-ink bg-paper"
			type="color"
			value={value || (hex ? fallback : themed)}
			oninput={(event) => change(event.currentTarget.value)}
		/>
		{#if hex}
			<input
				type="text"
				class="code border-2 border-ink bg-paper"
				aria-label={m.theme_hex({label})}
				aria-invalid={invalid !== undefined}
				aria-describedby={`${id}-note`}
				autocomplete="off"
				spellcheck="false"
				value={invalid ?? (value || fallback)}
				oninput={(event) => {
					const text = event.currentTarget.value;
					if (isHexColour(text)) change(text.toLowerCase());
					else invalid = text;
				}}
			/>
		{/if}
	</span>
	{#if hex}
		<p class="caption text-ink-2" id={`${id}-note`} aria-live="polite">{invalid !== undefined ? m.theme_bad_hex() : note}</p>
	{/if}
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

	.hex {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0 var(--spacing-s-1);
		border-color: var(--color-rule);
	}

	.hex button {
		order: 1;
		padding-inline: var(--spacing-s-1);
	}

	.code {
		width: 6rem;
		height: 44px;
		font-size: var(--type-body);
		text-align: center;
	}

	.hex p {
		grid-column: 1 / -1;
	}

	@media (max-width: 374px) {
		.hex {
			grid-template-columns: 1fr;
		}
		.hex .controls {
			margin-inline-start: 0;
			justify-content: space-between;
		}
		.hex .code {
			flex: 1;
		}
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
