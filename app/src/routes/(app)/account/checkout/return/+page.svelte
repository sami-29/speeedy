<script lang="ts">
import { readPlan } from "@speeedy/contracts";
import { onMount } from "svelte";
import { waitForPlus } from "#lib/account/client.ts";
import { m } from "#lib/paraglide/messages.js";

// Polar sends the buyer here after paying. Its webhook can land a little later, so the page
// reads the plan for about 20 seconds before saying Plus is not confirmed yet.
let status = $state<"checking" | "active" | "pending">("checking");
onMount(() => {
	let gone = false;
	waitForPlus(() => readPlan(fetch)).then((active) => {
		if (!gone) status = active ? "active" : "pending";
		// Plus has just started: Sync reads the plan again, and asks for consent once.
		if (active)
			void import("#lib/sync/instance.ts").then(({ restartSync }) =>
				restartSync(),
			);
	});
	return () => {
		gone = true;
	};
});
</script>

<svelte:head>
	<title>{m.account_return_name()} - {m.site_name()}</title>
</svelte:head>

<section class="page-column pt-s-4 pb-s-5 space-y-s-3">
	<h1 class="headline">{m.account_return_title()}</h1>
	<div aria-live="polite">
		{#if status === "checking"}
			<p class="lead" role="status">{m.account_return_checking()}</p>
		{:else if status === "active"}
			<p class="lead" role="status">{m.account_return_active()}</p>
		{:else}
			<p class="lead max-w-[40ch]" role="status">{m.account_return_pending()}</p>
		{/if}
	</div>
	<p><a class="underline" href="/account">{m.account_checkout_to_account()}</a></p>
</section>
