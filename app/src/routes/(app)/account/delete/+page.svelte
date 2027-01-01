<script lang="ts">
import { onMount } from "svelte";
import {
	ACCOUNT_EXPORT_PATH,
	type AccountResult,
	deleteAccount,
	openPortal,
	readAccount,
} from "#lib/account/client.ts";
import SignInForm from "#lib/account/SignInForm.svelte";
import { PLUS_ON_SALE } from "#lib/legal/status.ts";
import { m } from "#lib/paraglide/messages.js";
import { plusOffer } from "#lib/support.ts";
import { forgetSyncStatus } from "#lib/sync/events.ts";
import { visitContext } from "#lib/visit.ts";

// Ticket 50: /account/delete (also Play's web deletion link). Signed in: one confirmation.
// Signed out: prove the email with a code first, then one confirmation. Device data stays.
let account = $state.raw<AccountResult | null>(null);
let showPortal = $state(false);
let busy = $state(false);
let deleted = $state(false);
let problem = $state("");

async function refresh() {
	if (busy) return;
	busy = true;
	account = await readAccount();
	busy = false;
}

onMount(async () => {
	showPortal = plusOffer(visitContext().surface, PLUS_ON_SALE).portal;
	await refresh();
});

async function manageBilling() {
	busy = true;
	problem = "";
	const result = await openPortal();
	busy = false;
	if (result.kind === "redirect") location.assign(result.url);
	else if (result.kind === "signed_out") account = { kind: "signed_out" };
	else if (result.kind === "no_subscription")
		problem = m.account_billing_none();
	else if (result.kind === "rate_limited")
		problem = m.account_checkout_rate_limited();
	else problem = m.account_sign_in_failed();
}

async function confirmDelete() {
	busy = true;
	problem = "";
	const result = await deleteAccount();
	busy = false;
	if (result === "deleted") {
		deleted = true;
		account = { kind: "signed_out" };
		// Deleted here on purpose: the account page says nothing of being signed out.
		forgetSyncStatus();
	} else if (result === "signed_out") {
		account = { kind: "signed_out" };
	} else if (result === "rate_limited") {
		problem = m.account_sign_in_rate_limited();
	} else {
		problem = m.account_sign_in_failed();
	}
}
</script>

<svelte:head>
	<title>{m.account_delete_name()} - {m.site_name()}</title>
</svelte:head>

<section class="page-column pt-s-4 pb-s-5 space-y-s-4">
	<div class="space-y-s-2">
		<h1 class="headline">{m.account_delete_title()}</h1>
		<p class="lead max-w-[44ch]">{m.account_delete_lead()}</p>
	</div>

	<div class="space-y-s-2 max-w-[44ch]">
		<p>{m.account_delete_cancel_instead()}</p>
		{#if showPortal && account?.kind === "signed_in"}
			<p>
				<button
					class="underline"
					type="button"
					disabled={busy}
					onclick={manageBilling}>{m.account_billing()}</button
				>
			</p>
		{/if}
		<p>{m.account_delete_refund_contact()}</p>
	</div>

	<div aria-live="polite" class="space-y-s-3">
		{#if deleted}
			<p class="lead max-w-[44ch]" role="status">{m.account_delete_done()}</p>
		{:else if account?.kind === "signed_in"}
			<p>{m.account_signed_in_as({ email: account.email })}</p>
			<p>
				<a
					class="underline"
					href={ACCOUNT_EXPORT_PATH}
					download="speeedy-data.json">{m.account_delete_export_first()}</a
				>
			</p>
			<button
				class="button-primary"
				type="button"
				disabled={busy}
				onclick={confirmDelete}
			>
				{busy ? m.account_delete_deleting() : m.account_delete_button()}
			</button>
			{#if problem}
				<p class="label" role="alert">{problem}</p>
			{/if}
		{:else if account?.kind === "signed_out"}
			<p>{m.account_delete_prove_email()}</p>
			<SignInForm askAdult={false} onSignedIn={refresh} />
		{:else if account?.kind === "failed"}
			<p>{busy ? m.account_loading() : m.account_load_failed()}</p>
			<button class="text-button" type="button" aria-disabled={busy} onclick={refresh}>
				{m.account_try_again()}
			</button>
		{/if}
	</div>
</section>
