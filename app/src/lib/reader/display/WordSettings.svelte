<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import NumberRow from "../NumberRow.svelte";
import type { ReaderSettings } from "../settings.ts";
import ColourRow from "./ColourRow.svelte";
import SwitchRow from "./SwitchRow.svelte";
import { FOCUS_POSITIONS, PERIPHERAL_COUNT_RANGE } from "./settings.ts";

let {
	settings,
	onchange,
	used,
}: {
	settings: ReaderSettings;
	onchange: (change: Partial<ReaderSettings>) => void;
	/** The settings the open mode reads. Rows for the others are left out. */
	used: readonly string[];
} = $props();

const has = (id: keyof ReaderSettings) => used.includes(id);
const positionName = (position: (typeof FOCUS_POSITIONS)[number]) =>
	({
		early: m.reader_position_early,
		balanced: m.reader_position_balanced,
		late: m.reader_position_late,
	})[position]();
</script>

<div class="settings" role="group" aria-label={m.reader_group_words()}>
	{#if has("bionic")}
		<SwitchRow
			id="setting-bionic"
			label={m.reader_bionic()}
			note={m.reader_bionic_note()}
			checked={settings.bionic}
			onchange={(bionic) => onchange({ bionic })}
		/>
	{/if}
	{#if has("focusPosition")}
		<fieldset class="position" aria-describedby="setting-focusPosition-note">
			<legend class="label">{m.reader_position()}</legend>
			<div class="choices">
				{#each FOCUS_POSITIONS as position (position)}
					<label class="choice label">
						<input
							type="radio"
							name="focus-position"
							value={position}
							checked={settings.focusPosition === position}
							onchange={() => onchange({ focusPosition: position })}
						/>
						{positionName(position)}
					</label>
				{/each}
			</div>
			<p id="setting-focusPosition-note" class="caption text-ink-2">{m.reader_position_note()}</p>
		</fieldset>
	{/if}
	{#if has("fadeWords")}
		<SwitchRow
			id="setting-fadeWords"
			label={m.reader_fade()}
			note={m.reader_fade_note()}
			checked={settings.fadeWords}
			onchange={(fadeWords) => onchange({ fadeWords })}
		/>
	{/if}
	{#if has("peripheral")}
		<SwitchRow
			id="setting-peripheral"
			label={m.reader_peripheral()}
			note={m.reader_peripheral_note()}
			checked={settings.peripheral}
			onchange={(peripheral) => onchange({ peripheral })}
		/>
		{#if settings.peripheral}
			<NumberRow
				id="setting-peripheralCount"
				label={m.reader_peripheral_count()}
				value={settings.peripheralCount}
				range={PERIPHERAL_COUNT_RANGE}
				sub
				onchange={(peripheralCount) => onchange({ peripheralCount })}
			/>
		{/if}
	{/if}
	{#if has("colourQuotes")}
		<SwitchRow
			id="setting-colourQuotes"
			label={m.reader_quotes()}
			note={m.reader_quotes_note()}
			checked={settings.colourQuotes}
			onchange={(colourQuotes) => onchange({ colourQuotes })}
		/>
		{#if settings.colourQuotes}
			<ColourRow
				id="setting-quoteColour"
				label={m.reader_quote_colour()}
				resetLabel={m.reader_quote_colour_reset()}
				value={settings.quoteColour}
				fallback="--reading-quote"
				sub
				onchange={(quoteColour) => onchange({ quoteColour })}
			/>
		{/if}
	{/if}
	{#if has("colourAsides")}
		<SwitchRow
			id="setting-colourAsides"
			label={m.reader_asides()}
			note={m.reader_asides_note()}
			checked={settings.colourAsides}
			onchange={(colourAsides) => onchange({ colourAsides })}
		/>
		{#if settings.colourAsides}
			<ColourRow
				id="setting-asideColour"
				label={m.reader_aside_colour()}
				resetLabel={m.reader_aside_colour_reset()}
				value={settings.asideColour}
				fallback="--reading-aside"
				sub
				onchange={(asideColour) => onchange({ asideColour })}
			/>
		{/if}
	{/if}
</div>

<style>
	/* These rows carry on from "Words per flash" above: no rule or gap between them. */
	.settings {
		display: grid;
		margin-top: calc(-1 * var(--spacing-s-1));
	}

	.position {
		min-width: 0;
		margin: 0;
		padding: var(--spacing-s-1) 0;
		border: 0;
		border-bottom: 2px solid var(--color-ink);
	}

	/* A legend sits on the border box: float it so the rule and padding stay with the row. */
	.position legend {
		float: left;
		width: 100%;
		padding: 0;
	}

	.choices {
		clear: both;
		display: flex;
		flex-wrap: wrap;
		gap: var(--spacing-s-2);
	}

	.choice {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-height: 44px;
		cursor: pointer;
	}

	.choice input {
		width: 24px;
		height: 24px;
		margin: 0;
		accent-color: var(--color-ink);
	}

	.position p {
		margin: 0;
		max-width: 52ch;
	}
</style>
