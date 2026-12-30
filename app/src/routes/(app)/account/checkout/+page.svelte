<script lang="ts">
import { onMount } from "svelte";
import { type CheckoutResult, startCheckout } from "#lib/account/client.ts";
import { m } from "#lib/paraglide/messages.js";
import { plusOffer } from "#lib/support.ts";
import { visitContext } from "#lib/visit.ts";
import { goto } from "$app/navigation";

// The way into Polar's checkout. `/plus` links here only once Plus is on sale, and the Worker
// refuses checkout until then (`not_on_sale`) except on a preview opened for testing. The
// Android app may carry no payment UI, so there it only says where Plus is sold.
let sells = $state(false);
let ready = $state(false);
onMount(() => {
	sells = plusOffer(visitContext().surface, true).checkout;
	ready = true;
});

const uid = $props.id();
let adult = $state(false);
let busy = $state(false);
let outcome = $state<CheckoutResult["kind"] | null>(null);

async function open(event: SubmitEvent) {
	event.preventDefault();
	if (busy || !adult) return;
	busy = true;
	outcome = null;
	const result = await startCheckout(fetch);
	if (result.kind === "redirect") {
		window.location.assign(result.url);
		return;
	}
	busy = false;
	if (result.kind === "signed_out") {
		await goto("/account/sign-in?next=/account/checkout");
		return;
	}
	outcome = result.kind;
}
</script>

<svelte:head>
	<title>{m.account_checkout_name()} - {m.site_name()}</title>
</svelte:head>

<section class="page-column pt-s-4 pb-s-5 space-y-s-4">
	<h1 class="headline">{m.account_checkout_title()}</h1>
	{#if ready && !sells}
		<p class="lead max-w-[40ch]">{m.account_checkout_web_only()}</p>
	{:else if ready}
		<p class="lead max-w-[40ch]">{m.account_checkout_lead()}</p>
		<form class="checkout" aria-label={m.account_checkout_continue()} onsubmit={open}>
			<label class="check" for="{uid}-adult">
				<input id="{uid}-adult" type="checkbox" required bind:checked={adult} />
				<span>{m.account_checkout_adult()}</span>
			</label>
			<!-- The busy guard in open blocks repeat submits without dropping keyboard focus. -->
			<button class="button-primary action" type="submit" disabled={!adult} aria-disabled={busy || !adult}>
				{busy ? m.account_checkout_opening() : m.account_checkout_continue()}
			</button>
		</form>
		<div aria-live="assertive">
			{#if outcome === "already_plus"}
				<p class="label" role="alert">
					{m.account_checkout_already()}
					<a class="underline" href="/account">{m.account_checkout_to_account()}</a>
				</p>
			{:else if outcome === "not_on_sale"}
				<p class="label" role="alert">{m.plus_soon()} {m.plus_soon_text()}</p>
			{:else if outcome === "rate_limited"}
				<p class="label" role="alert">{m.account_checkout_rate_limited()}</p>
			{:else if outcome === "failed"}
				<p class="label" role="alert">{m.account_checkout_failed()}</p>
			{/if}
		</div>
	{/if}
</section>

<style>
	.checkout {
		display: grid;
		gap: var(--spacing-s-3);
		max-width: 28rem;
	}
	.check {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-height: 44px;
		cursor: pointer;
	}
	.check input {
		flex: none;
		width: 24px;
		height: 24px;
		margin: 0;
		accent-color: var(--color-ink);
	}
	.action {
		min-height: 52px;
		justify-self: start;
		cursor: pointer;
	}
	.action[aria-disabled="true"] {
		background: var(--color-paper-2);
		color: var(--color-ink-3);
		cursor: default;
	}
</style>
