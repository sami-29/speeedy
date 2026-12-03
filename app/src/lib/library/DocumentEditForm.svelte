<script lang="ts">
import { untrack } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { library } from "./instance.ts";
import { LANGUAGES, languageName } from "./languages.ts";
import { type DocumentMeta, LibraryError } from "./store.ts";

// Rename a document or set its language. The cards and the table share it.
let {
	doc,
	onsaved,
	oncancel,
}: { doc: DocumentMeta; onsaved: () => Promise<void>; oncancel: () => void } =
	$props();

// A form edits the document it was opened on.
let title = $state(untrack(() => doc.title));
let language = $state(untrack(() => doc.languageOverride ?? ""));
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
