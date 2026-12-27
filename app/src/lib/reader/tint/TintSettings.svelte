<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import NumberRow from "../NumberRow.svelte";
import type { ReaderSettings } from "../settings.ts";
import { TINT_INTENSITY_RANGE, TINTS, type Tint } from "./settings.ts";
import "./tint.css";

/** The panel's Comfort group: the colour tint and how strong it is. */
let {
	settings,
	onchange,
}: {
	settings: ReaderSettings;
	onchange: (change: Partial<ReaderSettings>) => void;
} = $props();

const tintName = (tint: Tint) =>
	({
		none: m.reader_tint_none(),
		peach: m.reader_tint_peach(),
		mint: m.reader_tint_mint(),
		parchment: m.reader_tint_parchment(),
	})[tint];
</script>

<section aria-labelledby="group-comfort">
	<h3 id="group-comfort" class="group title">{m.reader_group_comfort()}</h3>
	<fieldset class="choices" aria-describedby="tint-note">
		<legend class="sr-only">{m.reader_tint()}</legend>
		{#each TINTS as tint (tint)}
			<label class="check label">
				<input
					type="radio"
					name="tint"
					value={tint}
					checked={settings.tint === tint}
					onchange={() => onchange({ tint })}
				/>
				{tintName(tint)}
			</label>
		{/each}
	</fieldset>
	<p id="tint-note" class="caption text-ink-2">{m.reader_tint_note()}</p>
	{#if settings.tint !== "none"}
		<NumberRow
			id="tintIntensity"
			label={m.reader_tint_intensity()}
			note={m.reader_tint_intensity_note()}
			unit="%"
			value={settings.tintIntensity}
			range={TINT_INTENSITY_RANGE}
			onchange={(tintIntensity) => onchange({ tintIntensity })}
		/>
	{/if}
</section>

<style>
	/* The panel's group, heading and choices, which its scoped styles do not reach here. */
	section {
		display: grid;
		gap: var(--spacing-s-1);
		min-width: 0;
	}

	.group {
		margin: 0;
		padding-bottom: var(--spacing-s-1);
		border-bottom: var(--rule-heavy) solid var(--color-ink);
	}

	.choices {
		display: flex;
		flex-wrap: wrap;
		gap: var(--spacing-s-2);
		margin: 0;
		padding: 0;
		border: 0;
	}

	.check {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-height: 44px;
		cursor: pointer;
	}

	.check input {
		width: 24px;
		height: 24px;
		margin: 0;
		accent-color: var(--color-ink);
	}

	.caption {
		margin: 0;
	}
</style>
