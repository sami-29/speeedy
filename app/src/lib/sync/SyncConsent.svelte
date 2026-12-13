<script lang="ts">
import { onMount } from "svelte";
import { plusFigures } from "#lib/legal/figures.ts";
import { m } from "#lib/paraglide/messages.js";

// The Sync consent screen (ticket 56's copy), once per Account after the first checkout. Sync
// stays off until [Turn on Sync]; [Not now] is kept on the Account too, and Server Voices
// work either way. Escape closes it unanswered, so it asks again on the next visit.

let {
	onanswer,
	onclose,
}: {
	/** Saves the answer on the Account; false when it could not. */
	onanswer: (consent: "on" | "off") => Promise<boolean>;
	onclose: () => void;
} = $props();

const uid = $props.id();
const size = plusFigures().sync;

let dialog: HTMLDialogElement;
let saving = $state(false);
let failed = $state(false);

onMount(() => dialog.showModal());

async function answer(consent: "on" | "off") {
	if (saving) return;
	saving = true;
	failed = false;
	const saved = await onanswer(consent);
	saving = false;
	if (saved) dialog.close();
	else failed = true;
}
</script>

<!-- Keys typed here are the screen's own: the page behind it must not act on them. -->
<dialog
	bind:this={dialog}
	{onclose}
	onkeydown={(event) => event.stopPropagation()}
	aria-labelledby="{uid}-title"
	aria-describedby="{uid}-lead"
	data-testid="sync-consent"
>
	<div class="page-column py-s-5 grid content-start gap-s-4">
		<h2 class="headline" id="{uid}-title">{m.sync_consent_title()}</h2>
		<p class="lead max-w-[52ch]" id="{uid}-lead">{m.sync_consent_lead()}</p>
		<ul class="rule-heavy points">
			<li>{m.sync_consent_server()}</li>
			<li>{m.sync_consent_files()}</li>
			<li>{m.sync_consent_history()}</li>
			<li>{m.sync_consent_device_only({ size })}</li>
			<li>{m.sync_consent_turn_off()}</li>
		</ul>
		<div aria-live="assertive">
			{#if failed}
				<p class="label text-red-ink" role="alert">{m.sync_consent_failed()}</p>
			{/if}
		</div>
		<div class="flex flex-wrap items-center gap-s-2">
			<button type="button" class="button-primary" disabled={saving} onclick={() => answer("on")}
				>{m.sync_consent_on()}</button
			>
			<button
				type="button"
				class="segment border-2 border-ink"
				disabled={saving}
				onclick={() => answer("off")}>{m.sync_consent_not_now()}</button
			>
		</div>
	</div>
</dialog>

<style>
	/* A whole sheet of paper, like the feedback form: nothing floats and nothing shows through. */
	dialog {
		width: 100%;
		max-width: 100%;
		height: 100dvh;
		max-height: 100dvh;
		margin: 0;
		padding: 0;
		border: 0;
		background: var(--color-paper);
		color: var(--color-ink);
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	/* Rows between rules, as the Plus page lists what it adds. */
	.points {
		display: grid;
		max-width: 52ch;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.points li {
		padding-block: var(--spacing-s-2);
		border-bottom: 1px solid var(--color-rule);
		line-height: 1.5;
	}
</style>
