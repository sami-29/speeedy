<script lang="ts">
let {
	id,
	label,
	note,
	checked,
	sub = false,
	onchange,
}: {
	/** The box's id, and the stem of its note's. */
	id: string;
	label: string;
	note?: string;
	checked: boolean;
	/** The row belongs to the switch above it, and sits in from the edge. */
	sub?: boolean;
	onchange: (checked: boolean) => void;
} = $props();
</script>

<div class="row" class:sub>
	<label class="label name" for={id}>{label}</label>
	<input
		{id}
		type="checkbox"
		{checked}
		aria-describedby={note ? `${id}-note` : undefined}
		onchange={(event) => onchange(event.currentTarget.checked)}
	/>
	{#if note}<p id="{id}-note" class="caption note text-ink-2">{note}</p>{/if}
</div>

<style>
	.row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		column-gap: var(--spacing-s-2);
		min-height: 52px;
		padding-block: var(--spacing-s-1);
		border-bottom: 2px solid var(--color-ink);
	}

	.name {
		cursor: pointer;
	}

	input {
		width: 24px;
		height: 24px;
	}

	.sub .name,
	.sub .note {
		padding-inline-start: var(--spacing-s-2);
	}

	.note {
		grid-column: 1 / -1;
		margin: 0;
		max-width: 52ch;
	}
</style>
