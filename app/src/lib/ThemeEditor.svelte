<script lang="ts">
import { computeOrp } from "@speeedy/engine";
import { onMount } from "svelte";
import { luminance } from "./colour.ts";
import {
	customTheme,
	startingColours,
	type ThemeColours,
} from "./custom-theme.ts";
import { m } from "./paraglide/messages.js";
import { localizeHref } from "./paraglide/runtime.js";
import ColourRow from "./reader/display/ColourRow.svelte";
import { MAX_THEME_NAME, MAX_THEMES } from "./saved-themes.ts";
import { trackEvent } from "./telemetry.ts";
import { type ThemeDraft, theme } from "./theme.svelte.ts";
import type { ThemeFamily } from "./theme.ts";
import { themePlan } from "./theme-plan.svelte.ts";
import { visitContext } from "./visit.ts";

let {
	draft = $bindable(),
	families,
	onclose,
}: {
	draft: ThemeDraft;
	families: { id: ThemeFamily; label: string }[];
	onclose: () => void;
} = $props();

const starting = $derived(startingColours(draft.family, draft.side));
const picks = $derived(draft.picks[draft.side]);
const rows = $derived([
	{ key: "paper", label: m.theme_background() },
	{ key: "ink", label: m.theme_text() },
	{ key: "accent", label: m.theme_buttons() },
	{ key: "red", label: m.theme_position() },
] as const);

// What the draft's side shows, worked out from the draft itself, not from whatever is on screen.
const worked = $derived(customTheme(draft.family, draft.side, picks).tokens);

function adjustment(key: keyof ThemeColours) {
	const shown = worked[key];
	const pick = picks[key] ?? starting[key];
	if (shown === pick) return;
	return luminance(shown) < luminance(pick)
		? m.theme_darkened({ colour: shown })
		: m.theme_lightened({ colour: shown });
}

const words = $derived(m.theme_sample_line().split(" "));
let index = $state(0);
const word = $derived(computeOrp(words[index] ?? ""));
let close: HTMLButtonElement;
const access = $derived(themePlan.access);
const checking = $derived(themePlan.checking);
let error = $state<ReturnType<typeof theme.saveEditor>>();
const errors = {
	blank: m.theme_blank,
	taken: m.theme_taken,
	// Two devices together can bring more than 20: then it says how many to delete.
	full: () => {
		const count = theme.saved.length;
		return count > MAX_THEMES
			? m.theme_over({ count, over: count - MAX_THEMES + 1 })
			: m.theme_full();
	},
	storage: m.theme_storage,
	missing: m.theme_missing,
};

const checkPlan = () => themePlan.check();

async function save() {
	if (!access.allowed || checking) return;
	const editing = draft;
	const [, elsewhere] = await Promise.all([
		checkPlan(),
		theme.ownedElsewhere(),
	]);
	if (!themePlan.access.allowed || theme.editor !== editing) return;
	error = theme.saveEditor(editing, elsewhere);
	if (error) return;
	// A count only. The colours, the name and the starting Theme stay on the device.
	trackEvent("theme_saved", {});
	onclose();
}

onMount(() => {
	trackEvent("theme_editor_opened", {});
	void checkPlan();
	close.focus();
	function onEscape(event: KeyboardEvent) {
		if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
			return;
		if (document.querySelector(":modal, :popover-open")) return;
		event.preventDefault();
		onclose();
	}
	window.addEventListener("keydown", onEscape, true);
	return () => window.removeEventListener("keydown", onEscape, true);
});
</script>

<aside class="editor bg-paper text-ink" aria-labelledby="editor-title">
	<div class="flex items-center justify-between gap-s-1">
		<h2 class="title" id="editor-title">{draft.id ? m.theme_edit_title() : m.theme_make()}</h2>
		<button type="button" class="segment border-2 border-ink" bind:this={close}
			aria-label={m.theme_close()} onclick={onclose}>{m.theme_close_button()}</button>
	</div>

	<label class="label grid gap-s-1">
		{m.theme_start_from()}
		<select class="min-h-11 min-w-0 border-2 border-ink bg-paper px-s-1 text-(length:--type-body)" bind:value={draft.family}>
			{#each families as family (family.id)}
				<option value={family.id}>{family.label}</option>
			{/each}
		</select>
	</label>
	<div class="segment-group" role="group" aria-label={m.theme_appearance_legend()}>
		<button type="button" class="segment flex-1" aria-pressed={draft.side === "light"}
			onclick={() => (draft.side = "light")}>{m.theme_light()}</button>
		<button type="button" class="segment flex-1" aria-pressed={draft.side === "dark"}
			onclick={() => (draft.side = "dark")}>{m.theme_dark()}</button>
	</div>

	<div>
		{#each rows as {key,label} (draft.side + key)}
			<ColourRow id={`theme-${key}`} {label} hex
				resetLabel={m.theme_reset({label})}
				fallback={starting[key]}
				value={picks[key] ?? ""}
				note={adjustment(key)}
				onchange={(value) => {
					if (value) picks[key] = value;
					else delete picks[key];
				}} />
		{/each}
	</div>

	<section class="grid gap-s-2" aria-labelledby="theme-sample">
		<h3 id="theme-sample" class="caption text-ink-2">{m.theme_sample()}</h3>
		<div class="word" aria-live="polite">
			<span class="text-right">{word.before}</span><span class="text-red">{word.pivot}</span><span>{word.after}</span>
		</div>
		<p class="text-center">{m.theme_sample_line()}</p>
		<div class="h-1 bg-rule" aria-hidden="true">
			<div class="h-full bg-red" style:width={`${((index+1)/words.length)*100}%`}></div>
		</div>
		<button type="button" class="button-primary justify-self-center"
			onclick={() => (index = (index+1)%words.length)}>{m.theme_next()}</button>
	</section>

	<form class="grid gap-s-1 border-t-2 border-rule pt-s-2" onsubmit={(event) => {event.preventDefault(); void save();}}>
		<label class="label grid gap-s-1">
			{m.theme_name()}
			<input type="text" class="min-h-11 min-w-0 border-2 border-ink bg-paper px-s-1 text-(length:--type-body)"
				maxlength={MAX_THEME_NAME} autocomplete="off" bind:value={draft.name}
				aria-invalid={error === "blank" || error === "taken"}
				aria-describedby="theme-save-note" oninput={() => (error = undefined)} />
		</label>
		<div class="flex flex-wrap gap-s-1">
			<button type="submit" class="button-primary flex-1 gap-s-1" disabled={!access.allowed || checking}>
				{m.theme_save()}
				{#if access.note === "upgrade"}<span class="caption">{m.nav_plus()}</span>{/if}
			</button>
			<button type="button" class="segment border-2 border-ink" onclick={onclose}>{m.theme_cancel()}</button>
		</div>
		<div id="theme-save-note" aria-live="polite" class="caption text-ink-2">
			{#if access.note === "connect"}
				{m.theme_connect()}
				<button type="button" class="min-h-11 underline" disabled={checking} onclick={checkPlan}>{m.theme_retry()}</button>
			{:else if access.note === "upgrade"}
				{#if visitContext().surface === "twa"}
					{m.plus_web_only()}
				{:else}
					<a class="inline-flex min-h-11 items-center underline" href={localizeHref("/plus")}>{m.support_plus_link()}</a>
				{/if}
			{:else if error}
				{errors[error]()}
			{/if}
		</div>
	</form>
</aside>

<style>
	.editor {
		position: fixed;
		inset-inline: 0;
		bottom: 0;
		z-index: 30;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		gap: var(--spacing-s-2);
		padding: var(--spacing-s-2);
		padding-bottom: calc(var(--spacing-s-3) + env(safe-area-inset-bottom));
		height: 50dvh;
		overflow-y: auto;
		overscroll-behavior: contain;
		border-top: 2px solid;
	}
	.word {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		font: 700 2.25rem/1 var(--font-word);
	}
	@media (max-width: 374px) {
		.title {
			font-size: var(--type-lead);
		}
	}
	@media (max-width: 860px) {
		:global(body):has(.editor) {
			padding-bottom: 50dvh;
		}
	}
	@media (min-width: 861px) {
		:global(body):has(.editor) {
			padding-inline-end: min(26rem, 42vw);
		}
		.editor {
			inset-block: 0;
			left: auto;
			width: min(26rem, 42vw);
			height: auto;
			border-top: 0;
			border-left: 2px solid;
		}
	}
</style>
