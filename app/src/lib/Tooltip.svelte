<script lang="ts">
let {
	text,
	side = "top",
	align = "center",
}: {
	text: string;
	side?: "top" | "bottom";
	align?: "center" | "end";
} = $props();
</script>

<span
	class="tooltip"
	data-testid="tooltip"
	data-side={side}
	data-align={align}
	aria-hidden="true"
>
	{text}
</span>
