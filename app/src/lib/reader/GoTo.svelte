<script lang="ts">
import type { Document, Position } from "@speeedy/contracts";
import type { Engine } from "@speeedy/engine";
import { tick } from "svelte";
import Icon from "#lib/Icon.svelte";
import { progressSeeker } from "#lib/library/progress.ts";
import { m } from "#lib/paraglide/messages.js";
import Tooltip from "#lib/Tooltip.svelte";

let {
	engine,
	doc,
	beforeSeek,
	words,
}: { engine: Engine; doc: Document; beforeSeek: () => void; words: number } =
	$props();
let open = $state(false);
let unit = $state("percent");
let value = $state<number>();
let field = $state<HTMLInputElement>();
let toggle: HTMLButtonElement;
const seek = $derived(progressSeeker(doc));
function jump(position: Position) {
	beforeSeek();
	engine.seek(position);
	open = false;
	toggle.focus();
}
function submit(event: SubmitEvent) {
	event.preventDefault();
	if (value === undefined) return;
	if (unit === "percent") return jump(seek(value / 100));
	let left = value;
	for (const frame of engine.timeline.frames) {
		left -= frame.words;
		if (left <= 0) return jump(frame.position);
	}
}
async function expand() {
	open = !open;
	if (open) {
		engine.pause();
		value = undefined;
		await tick();
		field?.focus();
	}
}
</script>

<div class="goto-anchor">
	<button
		type="button"
		class="segment border-2 border-ink icon-button tooltip-trigger"
		bind:this={toggle}
		aria-label={m.reader_go_to()}
		aria-expanded={open}
		onclick={expand}
	>
		<Icon name="goto" />
		<Tooltip text={m.reader_go_to()} side="top" align="center" />
	</button>
	{#if open}
		<form onsubmit={submit}>
		<select aria-label={m.reader_location_type()} bind:value={unit} onchange={() => { value = undefined; }}>
			<option value="percent">{m.reader_percentage()}</option>
			<option value="word">{m.reader_word_number()}</option>
		</select>
		<input
			bind:this={field}
			aria-label={unit === "percent" ? m.reader_percentage() : m.reader_word_number()}
			type="number"
			required
			min={unit === "percent" ? 0 : 1}
			max={unit === "percent" ? 100 : words}
			step={unit === "percent" ? "any" : 1}
			bind:value={value}
		/>
		<button class="segment border-2 border-ink" type="submit">{m.reader_jump()}</button>
		<button class="segment" type="button" onclick={() => jump(seek(0))}>
			{m.reader_reset_progress()}
		</button>
	</form>
{/if}
</div>

<style>
	.goto-anchor {
		position: relative;
		display: inline-flex;
	}

	.icon-button {
		display: inline-grid;
		place-items: center;
		width: 44px;
		min-width: 44px;
		padding: 0;
	}

	@container reader (max-width: 860px) {
		.goto-anchor {
			position: static;
		}

		form {
			max-width: 100%;
		}
	}

	form {
		position: absolute;
		right: 0;
		bottom: calc(100% + var(--spacing-s-1));
		z-index: 20;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-1);
		padding: var(--spacing-s-1);
		background: var(--color-paper);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		max-width: min(92vw, 32rem);
	}

	input, select {
		background: var(--color-paper);
		color: var(--color-ink);
		border: 2px solid currentColor;
		padding: 0.5rem;
		min-height: 44px;
	}

	input {
		width: 10ch;
	}
</style>
