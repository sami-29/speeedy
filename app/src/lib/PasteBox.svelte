<script lang="ts">
import { onMount } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { isLoneWebAddress } from "#lib/reader/lone-link.ts";
import type { ReaderSource } from "#lib/reader/open.ts";

// The paste and drop box for public pages. It only collects a source; the page decides what
// happens next (the front door hands it to /reader). Any file is accepted here, and the
// reader says so if it cannot open one.
//
// The page is prerendered, so the box can be seen before it can work: until then the buttons
// are off, or a press would reload the page and lose the text.
let {
	onstart,
	ondemo,
}: {
	onstart: (source: ReaderSource) => void;
	/** Offers "Try the demo" beside Start. */
	ondemo?: () => void;
} = $props();

let ready = $state(false);
let picker: HTMLInputElement | undefined;
let text = $state("");
let error = $state("");
let dragging = $state(false);

function onSubmit(event: SubmitEvent) {
	event.preventDefault();
	if (text.trim() === "") {
		error = m.reader_empty();
		return;
	}
	// Nothing is fetched, so a lone address has no text to read: say so, and keep it.
	if (isLoneWebAddress(text)) {
		error = m.reader_link_only();
		return;
	}
	error = "";
	onstart({ kind: "text", text });
}

function onDrop(event: DragEvent) {
	event.preventDefault();
	dragging = false;
	const file = event.dataTransfer?.files[0];
	if (file) {
		onstart({ kind: "file", file });
		return;
	}
	const dropped = event.dataTransfer?.getData("text/plain") ?? "";
	if (dropped.trim() === "") return;
	if (isLoneWebAddress(dropped)) {
		text = dropped;
		error = m.reader_link_only();
		return;
	}
	onstart({ kind: "text", text: dropped });
}

function onDragLeave(event: DragEvent) {
	const box = event.currentTarget as HTMLElement;
	if (!box.contains(event.relatedTarget as Node | null)) dragging = false;
}

function openPicked() {
	const file = picker?.files?.[0];
	if (!file) return;
	if (picker) picker.value = "";
	onstart({ kind: "file", file });
}

onMount(() => {
	ready = true;
	// A file chosen before the page could hear of it is still in the input.
	openPicked();
});
</script>

<section
	data-testid="paste-box"
	aria-label={m.home_paste_label()}
	ondragover={(event) => {
		event.preventDefault();
		dragging = true;
	}}
	ondragleave={onDragLeave}
	ondrop={onDrop}
>
	<form onsubmit={onSubmit} class:dragging>
		<label for="paste-text" class="label block">{m.reader_text_label()}</label>
		<textarea
			id="paste-text"
			class="mt-s-1 block min-h-40 w-full border-2 border-ink bg-paper p-s-2 text-ink placeholder:text-ink-3"
			placeholder={m.reader_text_placeholder()}
			bind:value={text}
			oninput={() => (error = "")}
		></textarea>
		{#if error}
			<p role="alert" class="label mt-s-2 text-red-ink">{error}</p>
		{/if}
		<div class="mt-s-3 flex flex-wrap items-center gap-s-2">
			<button type="submit" class="button-primary" disabled={!ready}>
				{m.reader_start()}
			</button>
			<label class="segment file inline-flex items-center border-2 border-ink">
				{m.reader_file()}
				<input
					type="file"
					class="sr-only"
					bind:this={picker}
					onchange={openPicked}
				/>
			</label>
			{#if ondemo}
				<button
					type="button"
					class="segment border-2 border-ink"
					disabled={!ready}
					onclick={ondemo}>{m.library_try_demo()}</button
				>
			{/if}
		</div>
		<p class="caption mt-s-2 text-ink-2">
			{dragging ? m.reader_drop_active() : m.home_drop_hint()}
		</p>
	</form>
</section>

<style>
	.dragging textarea {
		background: var(--color-paper-2);
	}

	/* Off only for the moment before the page runs: no grey flash on every visit. */
	.button-primary:disabled {
		background: var(--color-accent);
		color: var(--color-on-accent);
	}

	.file:focus-within {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}
</style>
