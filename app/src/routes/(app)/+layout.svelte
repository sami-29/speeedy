<script lang="ts">
import { onMount } from "svelte";
import { loadAiFeatures } from "#lib/ai/features.svelte.ts";
import { attachInterfaceSounds } from "#lib/audio/interface-sounds.ts";
import type { AudioSystem } from "#lib/audio/system.ts";
import CommandPalette from "#lib/command/CommandPalette.svelte";
import { headerEnd } from "#lib/header-end.svelte.ts";
import { deLocalizeUrl } from "#lib/paraglide/runtime.js";
import Avatar from "#lib/profile/Avatar.svelte";
import { watchAchievements } from "#lib/profile/state.svelte.ts";
import SyncPrompts from "#lib/sync/SyncPrompts.svelte";
import { page } from "$app/state";

let { children } = $props();

const onAccount = $derived(
	deLocalizeUrl(page.url).pathname.replace(/(.)\/+$/, "$1") === "/account",
);

// The avatar sits at the end of the shared header, and its dot follows the Library on every
// app page: what is earned, and what is New.
onMount(() => {
	headerEnd.snippet = avatar;
	const stop = watchAchievements();
	return () => {
		headerEnd.snippet = undefined;
		stop();
	};
});

// Quiz me and Catch me up follow their flags, asked for as the app shows. Nothing waits.
onMount(loadAiFeatures);

// Sync starts with the app, once it has shown: it reads the plan and the Account's consent,
// and pulls only for a signed-in Account with Plus that agreed to it.
onMount(() => {
	void import("#lib/sync/instance.ts").then(({ startSync }) => startSync());
});

// Buttons, links and switches make a short sound inside the app, and never on a public page.
// The audio system is its own chunk, fetched once the app has shown, so no public page and
// no app page's first paint waits for it; a press before it arrives sounds when it does.
let loading: Promise<AudioSystem> | undefined;
const sound = () =>
	(loading ??= import("#lib/audio/instance.ts").then(({ audio }) => audio()));
onMount(() => {
	void sound();
	return attachInterfaceSounds(window, {
		press: (kind) => void sound().then((audio) => audio.press(kind)),
	});
});
</script>

{#snippet avatar()}
	<Avatar current={onAccount} />
{/snippet}

{@render children()}

<CommandPalette />
<SyncPrompts />
