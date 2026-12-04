<script lang="ts">
import { m } from "#lib/paraglide/messages.js";

let { title, name }: { title: string; name: string } = $props();
</script>

<svelte:head>
	<title>{name} - {m.site_name()}</title>
</svelte:head>

<div class="page-column pt-s-4">
	<h1 class="headline">{title}</h1>
	<p class="lead max-w-[52ch]">{m.app_shell_note()}</p>
</div>
