<script lang="ts">
import type {
	AiUsage,
	Document,
	Position,
	ReminderAnswer,
} from "@speeedy/contracts";
import { onMount, tick } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { catchUpPassage, savedReminder, saveReminder } from "../ai/catch-up.ts";
import { makeReminder } from "../ai/client.ts";
import { aiCache } from "../ai/instance.ts";
import AiAction from "./AiAction.svelte";
import AiUsageLine from "./AiUsageLine.svelte";
import type { Chapter } from "./navigation.ts";

let {
	doc,
	chapters,
	contentHash,
	language,
	at,
	onclose,
	onplay,
}: {
	doc: Document;
	chapters: readonly Chapter[];
	contentHash: string;
	language: string;
	at: Position;
	onclose: () => void;
	onplay: () => void;
} = $props();

let heading = $state<HTMLHeadingElement>();
let scope = $state<HTMLHeadingElement>();
let loaded = $state(false);
let reminder = $state<string>();
let usage = $state.raw<AiUsage>();
const passage = $derived(catchUpPassage(doc, chapters, at));

// Resolve the local copy before mounting anything that checks the reader's plan.
onMount(() => {
	heading?.focus();
	void savedReminder(aiCache(), contentHash, at).then((text) => {
		reminder = text;
		loaded = true;
	});
});

function request(signal: AbortSignal) {
	if (!passage)
		return Promise.resolve({ ok: false, error: "unknown" } as const);
	return makeReminder({ passage, language }, fetch, signal);
}

async function made(answer: ReminderAnswer, held: boolean) {
	reminder = answer.reminder;
	usage = answer.usage;
	void saveReminder(aiCache(), contentHash, at, answer.reminder);
	await tick();
	if (held) scope?.focus();
}
</script>

<section class="catch-up" aria-labelledby="catch-up-title" data-testid="catch-up-panel">
	<div class="column">
		<div class="head">
			<h2 class="headline" id="catch-up-title" tabindex="-1" bind:this={heading}>{m.catch_up_title()}</h2>
			<button type="button" class="segment border-2 border-ink" onclick={onclose}>{m.check_close()}</button>
		</div>
		<div class="rule-heavy" aria-hidden="true"></div>
		{#if reminder}
			<h3 class="label text-ink-2" tabindex="-1" bind:this={scope}>{m.catch_up_scope()}</h3>
			<p class="reminder" lang={language} dir="auto" data-testid="reminder-text">{reminder}</p>
			{#if usage}
				<AiUsageLine kind="reminder" {usage}/>
			{:else}
				<p class="caption text-ink-2" data-testid="reminder-saved">{m.catch_up_saved()}</p>
			{/if}
			<p class="caption text-ink-2">{m.catch_up_can_be_wrong()}</p>
		{:else if loaded}
			{#if passage}
				<AiAction kind="reminder" {request} onmade={made}/>
			{:else}
				<p role="status">{m.catch_up_short()}</p>
			{/if}
		{/if}
	</div>
	<div class="foot">
		<button type="button" class="segment border-2 border-ink" onclick={onplay}>{m.reader_play()}</button>
	</div>
</section>

<style>
	.catch-up {
		position: absolute;
		inset: 0;
		z-index: 5;
		display: grid;
		grid-template-rows: minmax(0, 1fr) auto;
		background: var(--color-paper);
		color: var(--color-ink);
	}
	.column {
		display: grid;
		align-content: start;
		grid-template-columns: minmax(0, 52ch);
		justify-content: center;
		gap: var(--spacing-s-2);
		padding: var(--spacing-s-2) var(--spacing-gutter);
		overflow-y: auto;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-1);
	}
	.foot {
		display: flex;
		justify-content: center;
		padding: var(--spacing-s-1) 0 max(var(--spacing-s-2), env(safe-area-inset-bottom));
	}

	h2,
	h3,
	p {
		margin: 0;
	}

	.reminder {
		font-size: 1.125rem;
		line-height: 1.6;
		overflow-wrap: anywhere;
	}
	:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}
</style>
