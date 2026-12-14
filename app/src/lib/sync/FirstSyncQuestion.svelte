<script lang="ts">
import type { FirstSyncAnswer } from "@speeedy/sync";
import { onMount } from "svelte";
import { m } from "#lib/paraglide/messages.js";

// First sync's one question (ticket 49): this device holds documents the account lacks.
// "Add" uploads them; "Keep" marks them device-only and keeps their earlier Sessions here.
// Documents with the same text merge either way. Escape leaves it unanswered: Sync waits.
// When another Account was signed in on this device, what was made signed out may be that
// reader's, so "Keep" comes first and takes the focus: the default sends nothing anywhere.
// It can then be about reading history alone, with no document (issue 111).

let {
	documents,
	keepFirst = false,
	onanswer,
	onclose,
}: {
	documents: number;
	keepFirst?: boolean;
	onanswer: (answer: FirstSyncAnswer) => void;
	onclose: () => void;
} = $props();

const uid = $props.id();
let dialog: HTMLDialogElement;

onMount(() => dialog.showModal());

function answer(given: FirstSyncAnswer) {
	onanswer(given);
	dialog.close();
}
</script>

<dialog
	bind:this={dialog}
	{onclose}
	onkeydown={(event) => event.stopPropagation()}
	aria-labelledby="{uid}-title"
	data-testid="first-sync-question"
>
	<div class="page-column py-s-5 grid content-start gap-s-4">
		<h2 class="headline max-w-[24ch]" id="{uid}-title">
			{documents === 0
				? m.sync_question_history()
				: documents === 1
					? m.sync_question_one()
					: m.sync_question({ count: documents })}
		</h2>
		<div class="flex flex-wrap items-center gap-s-2">
			{#if keepFirst}
				<button type="button" class="button-primary" onclick={() => answer("keep")}
					>{m.sync_question_keep()}</button
				>
				<button type="button" class="segment border-2 border-ink" onclick={() => answer("add")}
					>{m.sync_question_add()}</button
				>
			{:else}
				<button type="button" class="button-primary" onclick={() => answer("add")}
					>{m.sync_question_add()}</button
				>
				<button type="button" class="segment border-2 border-ink" onclick={() => answer("keep")}
					>{m.sync_question_keep()}</button
				>
			{/if}
		</div>
	</div>
</dialog>

<style>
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
</style>
