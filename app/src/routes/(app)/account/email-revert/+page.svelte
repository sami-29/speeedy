<script lang="ts">
import { onMount } from "svelte";
import { type UndoResult, undoEmailChange } from "#lib/account/client.ts";
import { m } from "#lib/paraglide/messages.js";
import { replaceState } from "$app/navigation";
import { page } from "$app/state";

// Issue 104: the link in the notice an Account's old address gets when the Account moves.
// Its token rides in the fragment, which no server or Referer sees. Nothing is sent until the
// reader asks, so a mail scanner that opens the link changes nothing.
let token = $state<string | null>(null);
let busy = $state(false);
let undone = $state(false);
let problem = $state("");

onMount(() => {
	token = location.hash.slice(1) || "";
	// The token leaves the address bar and this history entry.
	if (token) replaceState(page.url.pathname, page.state);
});

const PROBLEMS: Record<Exclude<UndoResult, "undone">, () => string> = {
	invalid_link: m.account_revert_invalid,
	taken: m.account_revert_taken,
	rate_limited: m.account_sign_in_rate_limited,
	failed: m.account_sign_in_failed,
};

async function undo() {
	if (!token) return;
	busy = true;
	problem = "";
	const result = await undoEmailChange(token);
	busy = false;
	if (result === "undone") undone = true;
	else problem = PROBLEMS[result]();
}
</script>

<svelte:head>
	<title>{m.account_revert_name()} - {m.site_name()}</title>
</svelte:head>

<section class="page-column pt-s-4 pb-s-5 space-y-s-4">
	<div class="space-y-s-2">
		<h1 class="headline">{m.account_revert_title()}</h1>
		<p class="lead max-w-[40ch]">{m.account_revert_lead()}</p>
	</div>
	<div aria-live="polite" class="space-y-s-2">
		{#if token === ""}
			<p class="label" role="alert">{m.account_revert_no_token()}</p>
		{:else if undone}
			<p class="lead max-w-[40ch]" role="status">{m.account_revert_done()}</p>
			<p><a class="underline" href="/account/sign-in">{m.account_revert_sign_in()}</a></p>
		{:else if token}
			<button class="button-primary" type="button" disabled={busy} onclick={undo}
				>{m.account_revert_button()}</button
			>
			{#if problem}
				<p class="label" role="alert">{problem}</p>
			{/if}
		{/if}
	</div>
</section>
