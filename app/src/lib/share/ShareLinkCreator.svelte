<script lang="ts">
import { onDestroy, onMount } from "svelte";
import { deviceStorage } from "#lib/device-storage.ts";
import { library, recoverPositions } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import { modeName } from "#lib/reader/copy.ts";
import { DEFAULT_MODE_ID, type ModeId } from "#lib/reader/modes.ts";
import { createReaderLoader, type ReaderLoader } from "#lib/reader/open.ts";
import { loadReaderMode, loadReaderSettings } from "#lib/reader/prefs.ts";
import { DEFAULT_READER_SETTINGS } from "#lib/reader/settings.ts";
import { type CreateResult, createSharePayload } from "./codec.ts";
import {
	SHARE_LINK_WARN_LENGTH,
	shareLinkIsLong,
	shareLinkUrl,
} from "./link.ts";
import { sharedTextSpeed } from "./shared-speed.ts";

let text = $state("");
let measured = $state.raw<CreateResult>();
let payload = $state("");
let error = $state("");
let copiedLink = $state("");
let includeMode = $state(false);
let includeWpm = $state(false);
let includeSteady = $state(false);
let usualWpm = $state(DEFAULT_READER_SETTINGS.wpm);
// The speed of the text being shared: its own, when the Library holds the same text.
let textWpm = $state<number | null>(null);
const currentWpm = $derived(textWpm ?? usualWpm);
let currentMode = $state<ModeId>(DEFAULT_MODE_ID);

onMount(() => {
	usualWpm = loadReaderSettings(deviceStorage()).wpm;
	currentMode = loadReaderMode(deviceStorage());
});

// Parsing runs in a worker, made only once there is text to look up, and never once the page
// is gone.
let loader: ReaderLoader | undefined;
let gone = false;
onDestroy(() => {
	gone = true;
	loader?.dispose();
});
const parse = async (pasted: string) => {
	if (gone) return null;
	loader ??= createReaderLoader();
	const parsed = await loader.parse(
		{ kind: "text", text: pasted },
		loadReaderSettings(deviceStorage()),
	);
	return parsed.ok ? parsed.document : null;
};

/** Looks the current text up now, or waits for the lookup already on its way. */
let lookUp: () => Promise<void> = async () => undefined;

// Once the writer stops typing, look the text up in the Library for its own speed.
$effect(() => {
	const current = text;
	let stale = false;
	textWpm = null;
	if (current.trim() === "") {
		lookUp = async () => undefined;
		return;
	}
	let found: Promise<void> | undefined;
	const look = () => {
		// A speed set just before coming here may still be waiting for the Library.
		found ??= recoverPositions()
			.then(() =>
				stale ? null : sharedTextSpeed(current, { parse, library: library() }),
			)
			.then((wpm) => {
				if (!stale) textWpm = wpm;
			})
			.catch(() => undefined);
		return found;
	};
	lookUp = look;
	const wait = setTimeout(look, 300);
	return () => {
		stale = true;
		clearTimeout(wait);
	};
});

const link = $derived(
	payload
		? shareLinkUrl(window.location.origin, payload, {
				wpm: includeWpm ? currentWpm : undefined,
				mode: includeMode ? currentMode : undefined,
				steady: includeSteady,
			})
		: "",
);
const longLink = $derived(link !== "" && shareLinkIsLong(link));
const copied = $derived(copiedLink !== "" && copiedLink === link);

const percent = (used: number) => Math.max(1, Math.ceil(used * 100));

// Measures the link as the writer types, so the size cap is visible before Create.
$effect(() => {
	const current = text;
	let stale = false;
	payload = "";
	error = "";
	if (current.trim() === "") {
		measured = undefined;
		return;
	}
	void createSharePayload(current).then((result) => {
		if (!stale) measured = result;
	});
	return () => {
		stale = true;
	};
});

async function onSubmit(event: SubmitEvent) {
	event.preventDefault();
	const submitted = text;
	const result = await createSharePayload(submitted);
	// The text changed meanwhile: this link would hold the old one.
	if (text !== submitted) return;
	if (!result.ok) {
		payload = "";
		error =
			result.reason === "empty"
				? m.share_empty()
				: m.share_too_long({ percent: String(percent(result.used)) });
		return;
	}
	// A text pasted just now may not be looked up yet: the link offers its own speed, never
	// the Usual Speed by mistake.
	await lookUp();
	if (text !== submitted) return;
	error = "";
	payload = result.payload;
}

async function onCopy() {
	// The link as the reader sees it when they copy it.
	const copying = link;
	try {
		await navigator.clipboard.writeText(copying);
		copiedLink = copying;
	} catch {
		copiedLink = "";
	}
}
</script>

<form onsubmit={onSubmit}>
	<label for="share-text" class="label block">{m.share_text_label()}</label>
	<textarea
		id="share-text"
		class="mt-s-1 block min-h-56 w-full border-2 border-ink bg-paper p-s-2 text-ink placeholder:text-ink-3"
		placeholder={m.share_text_placeholder()}
		bind:value={text}
	></textarea>
	<p class="caption mt-s-1 text-ink-2" aria-live="polite">
		{measured && measured.ok ? m.share_used({ percent: String(percent(measured.used)) }) : m.share_cap()}
	</p>
	<fieldset class="hints mt-s-2">
		<legend class="label">{m.share_options_label()}</legend>
		<label class="check label">
			<input type="checkbox" bind:checked={includeMode} />
			{m.share_include_mode({ mode: modeName(currentMode) })}
		</label>
		<label class="check label">
			<input type="checkbox" bind:checked={includeWpm} />
			{m.share_include_wpm({ wpm: String(currentWpm) })}
		</label>
		<label class="check label">
			<input type="checkbox" bind:checked={includeSteady} />
			{m.share_include_steady()}
		</label>
	</fieldset>
	{#if error}
		<p role="alert" class="label mt-s-2 text-red-ink">{error}</p>
	{/if}
	<div class="mt-s-3">
		<button type="submit" class="button-primary">{m.share_create()}</button>
	</div>
</form>

{#if link}
	<div class="mt-s-4">
		<label for="share-link" class="label block">{m.share_link_label()}</label>
		<div class="mt-s-1 flex flex-wrap gap-s-2">
			<input
				id="share-link"
				class="min-h-11 min-w-0 flex-1 basis-64 border-2 border-ink bg-paper px-s-2 text-ink"
				readonly
				value={link}
				onfocus={(event) => event.currentTarget.select()}
			/>
			<button type="button" class="segment border-2 border-ink" onclick={onCopy}>{m.share_copy()}</button>
		</div>
		<p class="caption mt-s-1 text-ink-2" aria-live="polite">{copied ? m.share_copied() : ""}</p>
		{#if longLink}
			<p
				class="caption mt-s-1 text-ink-2"
				role="status"
				data-testid="share-length-warning"
			>
				{m.share_length_warning({
					length: String(link.length),
					limit: String(SHARE_LINK_WARN_LENGTH),
				})}
			</p>
		{/if}
	</div>
{/if}

<style>
	.hints {
		border: 0;
		padding: 0;
		margin-inline: 0;
		display: grid;
		gap: var(--spacing-s-1);
	}

	.hints legend {
		padding: 0;
		margin-bottom: var(--spacing-s-1);
	}

	.check {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-height: 44px;
		cursor: pointer;
	}
</style>
