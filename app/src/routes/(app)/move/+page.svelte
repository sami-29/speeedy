<script lang="ts">
import { onMount } from "svelte";
import { deviceStorage } from "#lib/device-storage.ts";
import {
	type HandoffStatus,
	PAGES_DEV_ORIGIN,
	startHandoffReceiver,
} from "#lib/legacy-import/handoff.ts";
import { parseLegacyText } from "#lib/legacy-import/parse.ts";
import { library } from "#lib/library/instance.ts";

let status = $state<HandoffStatus>({ state: "waiting" });

onMount(() => {
	return startHandoffReceiver({
		win: window,
		allowedOrigin: PAGES_DEV_ORIGIN,
		deps: {
			library: library(),
			storage: deviceStorage(),
			parse: parseLegacyText,
		},
		onStatus(next) {
			status = next;
		},
	});
});
</script>

<svelte:head>
	<title>Moving your Library · Speeedy</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main class="mx-auto max-w-lg px-6 py-16">
	<h1 class="text-2xl font-semibold tracking-tight">Moving your Library</h1>

	{#if status.state === "waiting" || status.state === "importing"}
		<p class="mt-4 text-(length:--type-label) opacity-80">
			{status.state === "waiting"
				? "Waiting for your Library from speeedy.pages.dev…"
				: "Importing your documents and reading settings…"}
		</p>
	{:else if status.state === "done"}
		<p class="mt-4 text-(length:--type-label)">
			{#if status.result.documents.imported > 0}
				Moved {status.result.documents.imported}
				{status.result.documents.imported === 1 ? "document" : "documents"} to Speeedy.
			{:else if status.result.documents.duplicate > 0}
				Your Library is already up to date on this device.
			{:else}
				Your reading settings have been carried over.
			{/if}
		</p>
		<p class="mt-6">
			<a class="underline font-medium" href="/library">Open your Library</a>
		</p>
	{:else if status.state === "error"}
		<p class="mt-4 text-(length:--type-label)">
			Could not complete the transfer. Nothing on speeedy.pages.dev was removed — you can close this tab and try again.
		</p>
		<p class="mt-6">
			<a class="underline font-medium" href="/library">Open Speeedy</a>
		</p>
	{:else}
		<p class="mt-4 text-(length:--type-label) opacity-80">
			This page receives a Library transfer opened from speeedy.pages.dev.
		</p>
		<p class="mt-6">
			<a class="underline font-medium" href="/library">Open your Library</a>
		</p>
	{/if}
</main>
