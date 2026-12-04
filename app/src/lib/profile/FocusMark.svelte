<script lang="ts">
let { size }: { size: number } = $props();
</script>

<!-- A reader with no name and no photo: the reader's focus mark, a grey line of text split
     by the red pivot. -->
<svg
	viewBox="0 0 64 64"
	width={size}
	height={size}
	aria-hidden="true"
	data-testid="focus-mark"
>
	<path class="line" d="M15 32h11M38 32h11" />
	<path class="pivot" d="M32 22v20" />
</svg>

<style>
	svg {
		display: block;
	}

	.line {
		fill: none;
		stroke: var(--color-ink-3);
		stroke-width: 2.5;
		stroke-linecap: round;
	}

	.pivot {
		stroke: var(--color-red);
		stroke-width: 4;
		stroke-linecap: round;
	}
</style>
