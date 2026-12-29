<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { zoneName, zoneNote, zoneRange } from "./copy.ts";
import { SPEED_ZONES, zoneFor } from "./zones.ts";

let {
	wpm,
	onpick,
	compact = false,
}: {
	wpm: number;
	onpick: (wpm: number) => void;
	/** One row of the zone names, for the reader's bottom bar: no ranges and no note. */
	compact?: boolean;
} = $props();

const current = $derived(zoneFor(wpm));
</script>

{#if compact}
	<div role="group" aria-label={m.reader_zones_label()} class="segment-group row">
		{#each SPEED_ZONES as zone (zone.id)}
			<button
				type="button"
				class="segment"
				aria-pressed={current.id === zone.id}
				title={zoneRange(zone)}
				onclick={() => onpick(zone.target)}>{zoneName(zone.id)}</button
			>
		{/each}
	</div>
{:else}
	<div>
		<div role="group" aria-label={m.reader_zones_label()} class="zones">
			{#each SPEED_ZONES as zone (zone.id)}
				<button
					type="button"
					class="zone"
					aria-pressed={current.id === zone.id}
					onclick={() => onpick(zone.target)}
				>
					<span class="swatch" aria-hidden="true"></span>
					<span class="name">{zoneName(zone.id)}</span>
					<span class="range">{zoneRange(zone)}</span>
				</button>
			{/each}
		</div>
		<p class="caption mt-s-1 max-w-[52ch] text-ink-2" data-testid="zone-note">
			{zoneNote(current.id)}
		</p>
	</div>
{/if}

<style>
	.row {
		width: fit-content;
	}

	.row > .segment {
		padding-inline: var(--spacing-s-2);
	}

	/* The narrowest phones keep the zones and the feedback link on one row. */
	@media (max-width: 399px), (640px <= width < 1000px) and (max-height: 480px) {
		.row > .segment {
			padding-inline: var(--spacing-s-1);
		}
	}

	.zones {
		display: grid;
		border-top: 2px solid var(--color-ink);
	}

	.zone {
		display: grid;
		grid-template-columns: 18px 1fr auto;
		align-items: center;
		gap: var(--spacing-s-2);
		min-height: 44px;
		padding-inline: var(--spacing-s-1);
		border-bottom: 2px solid var(--color-rule);
		color: var(--color-ink-3);
		font-weight: 750;
		text-align: left;
		cursor: pointer;
	}

	.zone:hover {
		background: var(--color-paper-2);
	}

	.zone[aria-pressed="true"] {
		color: var(--color-ink);
	}

	/* Stroked when it is not the current zone, filled red when it is: red means "now". */
	.swatch {
		width: 18px;
		height: 18px;
		box-shadow: inset 0 0 0 2px var(--color-ink-3);
	}

	.zone[aria-pressed="true"] .swatch {
		background: var(--color-select);
		box-shadow: none;
	}

	.range {
		font-feature-settings: "tnum";
		font-weight: 600;
	}
</style>
