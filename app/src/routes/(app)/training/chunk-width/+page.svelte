<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { trainingDrills } from "#lib/training/registry.ts";

const view = trainingDrills.get("chunk-width")?.view();
</script>

<svelte:head>
	<title>{m.drill_chunk_page()} - {m.site_name()}</title>
</svelte:head>

{#await view then drill}
	{#if drill}
		<drill.default />
	{/if}
{/await}
