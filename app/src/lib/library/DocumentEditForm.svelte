<script lang="ts">
import { untrack } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { library } from "./instance.ts";
import { LANGUAGES, languageName } from "./languages.ts";
import { type DocumentMeta, LibraryError } from "./store.ts";

// Rename a document, set its language, or keep it on this device only. The cards and the table
// share it. Keeping it here is a Library write Sync pushes, so the account's copy is deleted.
let {
	doc,
	onsaved,
	oncancel,
}: { doc: DocumentMeta; onsaved: () => Promise<void>; oncancel: () => void } =
	$props();

// A form edits the document it was opened on.
let title = $state(untrack(() => doc.title));
let language = $state(untrack(() => doc.languageOverride ?? ""));
let deviceOnly = $state(untrack(() => doc.deviceOnly));
let error = $state("");

async function save(event: SubmitEvent) {
	event.preventDefault();
	if (title.trim() === "") {
		error = m.library_error_title();
		return;
	}
	try {
		const store = library();
		if (title.trim() !== doc.title) await store.rename(doc.id, title);
		if (language !== (doc.languageOverride ?? "")) {
			await store.setLanguageOverride(doc.id, language || null);
		}
		if (deviceOnly !== doc.deviceOnly)
			await store.setDeviceOnly(doc.id, deviceOnly);
		await onsaved();
	} catch (failure) {
		error =
			failure instanceof LibraryError && failure.code === "invalid-title"
				? m.library_error_title()
				: m.library_error_storage();
	}
}

/** The reader's languages, plus the document's own override when it is not in the list. */
const choices = $derived<string[]>(
	doc.languageOverride &&
		!(LANGUAGES as readonly string[]).includes(doc.languageOverride)
		? [doc.languageOverride, ...LANGUAGES]
		: [...LANGUAGES],
);
</script>

<form class="grid max-w-[40ch] gap-s-2" onsubmit={save}>
	<div>
		<label for="title-{doc.id}" class="label block">{m.library_field_title()}</label>
		<input
			id="title-{doc.id}"
			type="text"
			class="mt-s-1 block w-full border-2 border-ink bg-paper p-s-1 text-ink"
			bind:value={title}
		/>
	</div>
	<div>
		<label for="language-{doc.id}" class="label block">{m.library_field_language()}</label>
		<select
			id="language-{doc.id}"
			class="mt-s-1 block min-h-11 w-full border-2 border-ink bg-paper p-s-1 text-ink"
			bind:value={language}
		>
			<option value="">
				{doc.language === "und"
					? m.library_language_unknown()
					: m.library_language_detected({ language: languageName(doc.language) })}
			</option>
			{#each choices as code (code)}
				<option value={code}>{languageName(code)}</option>
			{/each}
		</select>
	</div>
	<div>
		<label class="check label">
			<input
				type="checkbox"
				bind:checked={deviceOnly}
				aria-describedby="device-only-note-{doc.id}"
			/>
			<span>{m.library_field_device_only()}</span>
		</label>
		<p id="device-only-note-{doc.id}" class="caption text-ink-2">
			{m.library_device_only_note()}
		</p>
	</div>
	{#if error}
		<p role="alert" class="label text-red-ink">{error}</p>
	{/if}
	<div class="flex flex-wrap gap-s-1">
		<button type="submit" class="button-primary">{m.library_save()}</button>
		<button type="button" class="segment border-2 border-ink" onclick={oncancel}
			>{m.library_cancel()}</button
		>
	</div>
</form>

<style>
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
</style>
