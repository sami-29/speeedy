<script lang="ts">
import { onMount } from "svelte";
import { library } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { handOff } from "#lib/reader/handoff.ts";
import { trackEvent } from "#lib/telemetry.ts";
import { goto } from "$app/navigation";
import { listenVoice } from "./listen-voice.ts";
import { type OwnText, ownTexts } from "./own-text.ts";
import { practiceText, type ReaderPractice } from "./practice.ts";

let { lesson, practice }: { lesson: number; practice: ReaderPractice } =
	$props();

const own = $derived(practice.own);
const voice = $derived(practice.voice);
// Undefined while the Library, or the device's voices, are being looked at.
let texts = $state.raw<OwnText[]>();
let chosen = $state<string>();
let unreadable = $state(false);
let live = true;
let speaks = $state<boolean>();
const ready = $derived(
	own ? texts !== undefined : voice ? speaks !== undefined : true,
);
const text = $derived(
	own && texts ? texts.find((entry) => entry.id === chosen) : undefined,
);

async function look() {
	texts = undefined;
	unreadable = false;
	let found: OwnText[] = [];
	let failed = false;
	try {
		found = await ownTexts(library());
	} catch {
		failed = true;
	}
	if (!live) return;
	texts = found;
	unreadable = failed;
	chosen = found[0]?.id;
}

onMount(() => {
	if (own) void look();
	if (voice)
		void listenVoice("en")
			.catch(() => false)
			.then((found) => {
				if (live) speaks = found;
			});
	return () => {
		live = false;
	};
});

function start() {
	const visit = { second: own?.second(), visitSpeed: true as const };
	if (own && text) {
		handOff({
			documentId: text.id,
			practice: { lesson, prompt: practice.prompt(), ...visit },
		});
	} else if (own) {
		handOff(practiceText(lesson, practice.passage, practice.prompt(), visit));
	} else if (voice) {
		const mode = speaks ? "listen" : "pacer";
		handOff(
			practiceText(
				lesson,
				practice.passage,
				speaks ? practice.prompt() : voice.pacerPrompt(),
				{ hints: { settings: {}, mode } },
			),
		);
	} else {
		handOff(practiceText(lesson, practice.passage, practice.prompt()));
	}
	trackEvent("lesson_started", { lesson });
	void goto(localizeHref("/reader"));
}
</script>

<div class="grid justify-items-start gap-s-2">
	{#if own}
		{#if !texts}
			<p class="label text-ink-2" role="status">{m.lesson_5_looking()}</p>
		{:else if texts.length > 0}
			<fieldset class="grid gap-0">
				<legend class="label mb-s-1">{m.lesson_5_choose()}</legend>
				{#each texts as entry (entry.id)}
					<label class="choice">
						<input type="radio" name="own-text" value={entry.id} bind:group={chosen} />
						<span>{m.lesson_5_choice({ title: entry.title, words: entry.words })}</span>
					</label>
				{/each}
			</fieldset>
			<p class="caption max-w-[60ch] text-ink-2">{own.ownNote()}</p>
		{:else if unreadable}
			<div class="label max-w-[60ch]" role="alert">
				{m.lesson_5_unreadable()}
				<button type="button" class="min-h-11 underline" onclick={look}>{m.theme_retry()}</button>
			</div>
		{:else}
			<p class="caption max-w-[60ch] text-ink-2" role="status">{own.builtInNote()}</p>
		{/if}
	{:else if voice}
		<p class="caption max-w-[60ch] text-ink-2" role="status">
			{speaks === undefined ? m.lesson_6_checking() : speaks ? voice.listenNote() : voice.pacerNote()}
		</p>
	{/if}
	<button type="button" class="button-primary" disabled={!ready} onclick={start}>{m.lesson_open_reader()}</button>
</div>
