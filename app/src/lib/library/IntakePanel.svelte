<script lang="ts">
import Icon from "#lib/Icon.svelte";
import { m } from "#lib/paraglide/messages.js";
import { isLoneWebAddress } from "#lib/reader/lone-link.ts";
import type { ReaderSource } from "#lib/reader/open.ts";

// The Library's one input row: a paste box, a file picker and the demo.
let {
	onadd,
	ondemo,
	busy,
	error,
	notice,
	text = $bindable(""),
}: {
	onadd: (source: ReaderSource) => void;
	ondemo: () => void;
	busy: boolean;
	error: string;
	/** A quiet line under the row, such as that a paste landed in the box. */
	notice: string;
	text?: string;
} = $props();

let dragging = $state(false);
let problem = $state("");
let start = $state<HTMLButtonElement>();

/** Puts the keyboard on Start, so a text pasted anywhere is one key from being read. */
export function focusStart(): void {
	problem = "";
	start?.focus();
}

function onSubmit(event: SubmitEvent) {
	event.preventDefault();
	if (text.trim() === "") {
		problem = m.reader_empty();
		return;
	}
	// Nothing is fetched, so a lone address has no text to read: say so, and keep it.
	if (isLoneWebAddress(text)) {
		problem = m.reader_link_only();
		return;
	}
	problem = "";
	onadd({ kind: "text", text });
}

function onDrop(event: DragEvent) {
	event.preventDefault();
	dragging = false;
	const file = event.dataTransfer?.files[0];
	if (file) {
		onadd({ kind: "file", file });
		return;
	}
	const dropped = event.dataTransfer?.getData("text/plain") ?? "";
	if (dropped.trim() === "") return;
	if (isLoneWebAddress(dropped)) {
		text = dropped;
		problem = m.reader_link_only();
		return;
	}
	onadd({ kind: "text", text: dropped });
}

function onDragLeave(event: DragEvent) {
	const panel = event.currentTarget as HTMLElement;
	if (!panel.contains(event.relatedTarget as Node | null)) dragging = false;
}

function onPick(event: Event) {
	const input = event.currentTarget as HTMLInputElement;
	const file = input.files?.[0];
	input.value = "";
	if (file) onadd({ kind: "file", file });
}
</script>

<div
	role="presentation"
	data-testid="intake-panel"
	ondragover={(event) => {
		event.preventDefault();
		dragging = true;
	}}
	ondragleave={onDragLeave}
	ondrop={onDrop}
>
	<form class="row" class:dragging onsubmit={onSubmit}>
		<label for="library-text" class="sr-only">{m.reader_text_label()}</label>
		<textarea
			id="library-text"
			rows="2"
			placeholder={m.library_paste_placeholder()}
			bind:value={text}
			oninput={() => (problem = "")}
		></textarea>
		<div class="flex flex-wrap items-center gap-s-1">
			<button type="submit" class="start" disabled={busy} bind:this={start}>{m.reader_start()}</button>
			<label class="segment file inline-flex items-center gap-s-1 border-2 border-ink">
				<Icon name="file" size={18} />
				{m.reader_file()}
				<input type="file" class="sr-only" onchange={onPick} />
			</label>
			<button
				type="button"
				class="segment inline-flex items-center gap-s-1 border-2 border-ink"
				disabled={busy}
				onclick={ondemo}
			>
				<Icon name="play" size={18} />
				{m.library_try_demo()}
			</button>
		</div>
		{#if problem || error}
			<p role="alert" class="label text-red-ink">{problem || error}</p>
		{/if}
		<p class="caption text-ink-2" role="status">
			{dragging ? m.reader_drop_active() : busy ? m.library_adding() : problem ? "" : notice}
		</p>
	</form>
</div>

<style>
	.row {
		display: grid;
		gap: var(--spacing-s-1);
		padding: var(--spacing-s-1);
		border: 2px solid var(--color-rule);
		border-radius: var(--radius-card);
		background: var(--color-paper);
		transition: border-color var(--motion-quick) var(--motion-ease);
	}

	.row:focus-within,
	.row.dragging {
		border-color: var(--color-accent-ink);
	}

	textarea {
		width: 100%;
		min-height: 3.5rem;
		max-height: 12rem;
		padding: var(--spacing-s-1);
		border: 0;
		background: transparent;
		color: var(--color-ink);
		resize: vertical;
		field-sizing: content;
	}

	textarea::placeholder {
		color: var(--color-ink-3);
	}

	.dragging textarea {
		background: var(--color-paper-2);
	}

	.start {
		min-height: 44px;
		padding-inline: var(--spacing-s-3);
		border-radius: var(--radius-control);
		background: var(--color-accent);
		color: var(--color-on-accent);
		font-weight: 800;
		cursor: pointer;
	}

	.start:hover:not(:disabled) {
		background: var(--color-accent-hover);
	}

	.start:disabled {
		background: var(--color-paper-2);
		color: var(--color-ink-3);
		cursor: default;
	}

	.file:focus-within {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}
</style>
