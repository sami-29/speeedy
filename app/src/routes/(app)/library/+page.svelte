<script lang="ts">
import { DOCUMENT_FORMAT_VERSION, type LauncherPage } from "@speeedy/contracts";
import { onDestroy, onMount, tick } from "svelte";
import { deviceStorage } from "#lib/device-storage.ts";
import Icon from "#lib/Icon.svelte";
import { TRUSTED_ORIGINS } from "#lib/launcher/config.ts";
import { startLauncherReceiver } from "#lib/launcher/receiver.ts";
import { saveLauncherPage } from "#lib/launcher/save.ts";
import { PAGES_DEV_MOVE_URL } from "#lib/legacy-import/handoff.ts";
import { startLegacyImport } from "#lib/legacy-import/start.ts";
import BackupPanel from "#lib/library/BackupPanel.svelte";
import DocumentEditForm from "#lib/library/DocumentEditForm.svelte";
import IntakePanel from "#lib/library/IntakePanel.svelte";
import { library, recoverPositions } from "#lib/library/instance.ts";
import {
	type LibraryView,
	loadLibraryPrefs,
	saveLibraryView,
	takeDyslexiaOffer,
	turnOnDyslexiaFont,
} from "#lib/library/library-prefs.ts";
import RecentCards from "#lib/library/RecentCards.svelte";
import { wordCount } from "#lib/library/recent.ts";
import SampleCards from "#lib/library/SampleCards.svelte";
import {
	type AddDocumentInput,
	type DocumentMeta,
	type RemovedDocument,
	UNDO_MS,
} from "#lib/library/store.ts";
import { documentTitle } from "#lib/library/title.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import IosInstallHint from "#lib/pwa/IosInstallHint.svelte";
import { takeNotice } from "#lib/reader/handoff.ts";
import { createReaderLoader, type ReaderSource } from "#lib/reader/open.ts";
import { loadReaderSettings } from "#lib/reader/prefs.ts";
import { startDemo, startReader, startSample } from "#lib/reader/start.ts";
import { recordReaderSettings } from "#lib/reader/synced-settings.ts";
import SupportReminder from "#lib/SupportReminder.svelte";
import LibraryLine from "#lib/stats/LibraryLine.svelte";
import SurveyCard from "#lib/surveys/SurveyCard.svelte";
import { holdSync } from "#lib/sync/changes.ts";
import { onSync } from "#lib/sync/events.ts";
import { goto } from "$app/navigation";

const loader = createReaderLoader();
const storage = deviceStorage();

let docs = $state.raw<DocumentMeta[]>([]);
const readTexts = $derived(
	docs.filter((doc) => doc.lastReadAt !== null).length,
);
let loaded = $state(false);
let busy = $state(false);
/** What the input row could not open, or why /reader sent the reader here. */
let error = $state(takeNotice() ?? "");
let storageError = $state("");
let text = $state("");
let pasted = $state(false);
let intake = $state<IntakePanel>();
let backup = $state<BackupPanel>();
let view = $state<LibraryView>(loadLibraryPrefs(storage).view);
/** The first visit's one line about the dyslexia font: asking, answered, or not shown. */
let dyslexia = $state<"ask" | "on" | "off">("off");
let words = $state<Record<string, number>>({});
let editing = $state<string | undefined>();
let pending = $state.raw<{ removed: RemovedDocument; title: string }>();
let undoTimer: ReturnType<typeof setTimeout> | undefined;
let undoButton = $state<HTMLButtonElement>();
/** Sync holds a delete's push while it can still be undone (ticket 49). */
let releaseSync: (() => void) | undefined;

/** The Undo window has closed: Sync may push what it held. */
function letSyncGo() {
	releaseSync?.();
	releaseSync = undefined;
}
/** A page a Firefox extension sent, waiting for the reader to keep or discard it. */
let asking = $state.raw<{
	page: LauncherPage;
	answer: (keep: boolean) => void;
}>();
let keepButton = $state<HTMLButtonElement>();
/** Changes when a restore brings in Sessions, so the stats line reads them again. */
let statsVersion = $state(0);
let gone = false;

const lastRead = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

async function refresh() {
	try {
		await startLegacyImport();
		await recoverPositions();
		docs = await library().list();
		storageError = "";
		void countWords();
	} catch {
		storageError = m.library_error_storage();
	}
	loaded = true;
}

/** The cards' word counts, one document at a time, so the list never waits for them. */
async function countWords() {
	for (const doc of docs) {
		if (gone || view !== "cards") return;
		if (words[doc.id] !== undefined) continue;
		const kept = await library()
			.load(doc.id)
			.catch(() => null);
		if (kept) words[doc.id] = wordCount(kept.document);
	}
}

function showAs(next: LibraryView) {
	view = next;
	saveLibraryView(storage, next);
	void countWords();
}

onMount(() => {
	void refresh().then(() => {
		if (gone || storageError) return;
		if (takeDyslexiaOffer(storage, { empty: docs.length === 0 })) {
			dyslexia = "ask";
		}
	});
	// The launcher extension opens this page and sends it the page to keep.
	const receiver = startLauncherReceiver({
		window,
		trusted: TRUSTED_ORIGINS,
		save: async (page) => {
			await saveLauncherPage(library(), page);
		},
		confirm: (page) =>
			new Promise<boolean>((resolve) => {
				asking = {
					page,
					answer: (keep) => {
						asking = undefined;
						resolve(keep);
					},
				};
			}),
		saved: () => {
			void goto(localizeHref("/reader"));
		},
	});
	return () => {
		receiver.stop();
		asking?.answer(false);
	};
});

$effect(() => {
	if (asking) keepButton?.focus();
});

// Sync changed the Library, or a text arrived: the list shows it.
onMount(() =>
	onSync((event) => {
		if (
			(event.kind === "outcome" &&
				event.outcome.status === "synced" &&
				event.outcome.writes > 0) ||
			(event.kind === "download" && event.progress.done > 0)
		)
			void refresh();
	}),
);

/** The site a launcher page came from, for the question. Empty when the address is unreadable. */
function sourceHost(page: LauncherPage): string {
	try {
		return new URL(page.url).host;
	} catch {
		return "";
	}
}

onDestroy(() => {
	gone = true;
	clearTimeout(undoTimer);
	letSyncGo();
	loader.dispose();
});

async function keepAndRead(input: AddDocumentInput, source: ReaderSource) {
	try {
		const store = library();
		const { meta } = await store.addDocument(input);
		await store.setCurrent(meta.id);
		await goto(localizeHref("/reader"));
	} catch {
		// The Library is out of reach (private window, storage blocked): the reader reads
		// the text without keeping it.
		startReader(source);
	}
}

async function add(source: ReaderSource) {
	error = "";
	pasted = false;
	busy = true;
	const parsed = await loader.parse(source, loadReaderSettings(storage));
	if (parsed.ok) {
		await keepAndRead(
			{
				document: parsed.document,
				title: documentTitle(parsed.title, parsed.document),
				language: parsed.language,
			},
			source,
		);
	} else {
		error = parsed.message;
	}
	busy = false;
}

/** As in 1.x, a paste anywhere on the page lands in the paste box, ready to start. */
async function onPaste(event: ClipboardEvent) {
	const target = event.target instanceof Element ? event.target : null;
	// A field, and a dialog on top of the page, take their own paste.
	if (target?.closest("input, textarea, select, [contenteditable], dialog")) {
		return;
	}
	const value = event.clipboardData?.getData("text/plain") ?? "";
	if (value.trim() === "" || busy) return;
	event.preventDefault();
	text = value;
	error = "";
	pasted = true;
	await tick();
	intake?.focusStart();
}

async function read(doc: DocumentMeta) {
	try {
		await library().setCurrent(doc.id);
		await goto(localizeHref("/reader"));
	} catch {
		storageError = m.library_error_storage();
	}
}

async function remove(doc: DocumentMeta) {
	// Undo takes the focus only from the row it removes, which takes the focus with it.
	const fromRow =
		document.activeElement?.closest(`[data-doc="${CSS.escape(doc.id)}"]`) !==
		null;
	// Held before the delete lands, so it is not pushed before Undo has had its 5 seconds.
	const release = holdSync();
	try {
		const removed = await library().deleteDocument(doc.id);
		clearTimeout(undoTimer);
		letSyncGo();
		releaseSync = release;
		pending = { removed, title: doc.title };
		undoTimer = setTimeout(() => {
			pending = undefined;
			letSyncGo();
		}, UNDO_MS);
		if (editing === doc.id) editing = undefined;
		await refresh();
		if (fromRow) {
			await tick();
			undoButton?.focus();
		}
	} catch {
		release();
		storageError = m.library_error_storage();
	}
}

async function undo() {
	const last = pending;
	if (!last) return;
	clearTimeout(undoTimer);
	pending = undefined;
	try {
		await library().restoreDocument(last.removed);
		await refresh();
	} catch {
		storageError = m.library_error_storage();
	}
	letSyncGo();
}
</script>

<svelte:head>
	<title>{m.nav_library()} - {m.site_name()}</title>
</svelte:head>

<svelte:window onpaste={onPaste} />

<div class="page-column pt-s-4">
	<h1 class="headline">{m.library_start_title()}</h1>
	{#if asking}
		{@const page = asking.page}
		<section
			class="mb-s-4 border-2 border-ink p-s-3"
			aria-labelledby="launcher-keep-title"
			role="alert"
			data-testid="launcher-confirm"
		>
			<h2 id="launcher-keep-title" class="title">{m.library_keep_title()}</h2>
			<p class="lead mt-s-1 [overflow-wrap:anywhere]">{documentTitle(page.title, page.document)}</p>
			<p class="caption mt-s-1 text-ink-2 [overflow-wrap:anywhere]">
				{m.library_keep_lead({ host: sourceHost(page) })}
			</p>
			<div class="mt-s-3 flex flex-wrap gap-s-2">
				<button
					type="button"
					class="button-primary"
					bind:this={keepButton}
					onclick={() => asking?.answer(true)}>{m.library_keep()}</button
				>
				<button
					type="button"
					class="segment border-2 border-ink"
					onclick={() => asking?.answer(false)}>{m.library_discard()}</button
				>
			</div>
		</section>
	{/if}
	<div>
		<IntakePanel
			bind:this={intake}
			bind:text
			onadd={add}
			ondemo={startDemo}
			{busy}
			error={error || storageError}
			notice={pasted ? m.library_pasted() : ""}
		/>
		{#if dyslexia === "ask"}
			<p class="label mt-s-2 text-ink-2">
				{m.library_dyslexia_ask()}
				<button
					type="button"
					class="turn-on"
					onclick={() => {
						const before = loadReaderSettings(storage);
						turnOnDyslexiaFont(storage);
						void recordReaderSettings(library(), before, {
							dyslexiaFont: true,
						}).catch(() => undefined);
						dyslexia = "on";
					}}>{m.library_dyslexia_turn_on()}</button
				>
			</p>
		{:else if dyslexia === "on"}
			<p class="label mt-s-2 text-ink-2" role="status">{m.library_dyslexia_on()}</p>
		{/if}
		<IosInstallHint />
	</div>
	<SurveyCard />
	{#key statsVersion}
		<LibraryLine />
	{/key}

	<div class="flex flex-wrap items-center justify-between gap-s-2">
		<h2 class="title">{m.library_recent_title()}</h2>
		<div class="segment-group" role="group" aria-label={m.library_view_legend()}>
			<button
				type="button"
				class="segment inline-flex items-center justify-center"
				aria-label={m.library_view_cards()}
				aria-pressed={view === "cards"}
				onclick={() => showAs("cards")}><Icon name="cards" /></button
			>
			<button
				type="button"
				class="segment inline-flex items-center justify-center"
				aria-label={m.library_view_table()}
				aria-pressed={view === "table"}
				onclick={() => showAs("table")}><Icon name="table" /></button
			>
		</div>
	</div>
	<div>
		<div role="status" aria-live="polite">
			{#if pending}
				<!-- The hairline drains over Undo's 5 seconds; the line goes when it has. -->
				<div class="deleted mb-s-2">
					<p class="label flex flex-wrap items-center gap-s-2">
						<span>{m.library_deleted({ title: pending.title })}</span>
						<button type="button" class="text-button" bind:this={undoButton} onclick={undo}>
							{m.library_undo()}
						</button>
					</p>
					{#key pending}
						<span class="drain" style:animation-duration="{UNDO_MS}ms" aria-hidden="true"></span>
					{/key}
				</div>
			{/if}
		</div>

		{#if loaded && docs.length === 0}
			<div data-testid="library-empty" class="grid gap-s-2">
				<p class="lead max-w-[52ch]">{m.library_empty_lead()}</p>
				<h3 class="label">{m.library_samples_label()}</h3>
				<SampleCards onread={startSample} />
			</div>
		{:else if docs.length > 0 && view === "cards"}
			<RecentCards
				{docs}
				{words}
				{editing}
				onread={read}
				onedit={(id) => (editing = id)}
				ondelete={remove}
				onsaved={refresh}
			/>
		{:else if docs.length > 0}
			<table class="w-full border-collapse text-left">
				<caption class="sr-only">{m.library_table_label()}</caption>
				<thead>
					<tr class="border-b-4 border-ink">
						<th scope="col" class="label py-s-1 pr-s-2">{m.library_col_title()}</th>
						<th scope="col" class="label py-s-1 pr-s-2">{m.library_col_progress()}</th>
						<th scope="col" class="label hidden py-s-1 pr-s-2 min-[861px]:table-cell">
							{m.library_col_last_read()}
						</th>
						<th scope="col" class="py-s-1"><span class="sr-only">{m.library_col_actions()}</span></th>
					</tr>
				</thead>
				<tbody>
					{#each docs as doc (doc.id)}
						<tr class="border-b-2 border-rule align-top hover:bg-paper-2" data-doc={doc.id}>
							<td class="py-s-2 pr-s-2 [overflow-wrap:anywhere]">{doc.title}</td>
							<td class="py-s-2 pr-s-2 whitespace-nowrap">
								{#if doc.textGone}
									<span class="text-ink-2">{m.library_text_gone()}</span>
								{:else if doc.newerFormat !== undefined && doc.newerFormat > DOCUMENT_FORMAT_VERSION}
									<span class="text-ink-2">{m.reader_update_to_open()}</span>
								{:else if doc.awaitingText}
									<span class="text-ink-2">{m.library_not_downloaded()}</span>
								{:else}
									{Math.round(doc.progress * 100)}%
								{/if}
							</td>
							<td class="hidden py-s-2 pr-s-2 whitespace-nowrap min-[861px]:table-cell">
								{doc.lastReadAt === null ? m.library_never_read() : lastRead.format(doc.lastReadAt)}
							</td>
							<td class="py-s-1">
								<div class="flex flex-wrap justify-end gap-s-1">
									<button
										type="button"
										class="segment border-2 border-ink"
										aria-label={m.library_read_label({ title: doc.title })}
										onclick={() => read(doc)}>{m.library_read()}</button
									>
									<button
										type="button"
										class="segment border-2 border-ink"
										aria-label={m.library_edit_label({ title: doc.title })}
										aria-expanded={editing === doc.id}
										onclick={() => (editing = editing === doc.id ? undefined : doc.id)}
										>{m.library_edit()}</button
									>
									<button
										type="button"
										class="segment border-2 border-ink"
										aria-label={m.library_delete_label({ title: doc.title })}
										onclick={() => remove(doc)}>{m.library_delete()}</button
									>
								</div>
							</td>
						</tr>
						{#if editing === doc.id}
							<tr class="border-b-2 border-rule">
								<td colspan="4" class="py-s-2">
									<DocumentEditForm
										{doc}
										onsaved={async () => {
											editing = undefined;
											await refresh();
										}}
										oncancel={() => (editing = undefined)}
									/>
								</td>
							</tr>
						{/if}
					{/each}
				</tbody>
			</table>
		{/if}

		{#if loaded}
			<!-- The Move (ADR 0006): 1.x readers on speeedy.pages.dev bring their Library over from there. -->
			<p data-testid="library-move" class="label mt-s-3">
				{m.library_move_lead()}
				<a class="underline" href={PAGES_DEV_MOVE_URL} data-sveltekit-reload>{m.library_move_link()}</a>
			</p>
		{/if}
	</div>

	<BackupPanel
		bind:this={backup}
		onrestored={() => {
			statsVersion += 1;
			words = {};
			void refresh();
		}}
	/>
	{#if docs.length > 0}
		<SupportReminder place="page" {readTexts} ondismiss={() => backup?.focus()} />
	{/if}
</div>

<style>
	/* A text action: underlined like a link, with a 44px target. */
	.text-button {
		min-height: 44px;
		padding: 0;
		background: none;
		border: 0;
		color: var(--link-color);
		font: inherit;
		text-decoration: underline;
		text-underline-offset: 0.2em;
		cursor: pointer;
	}

	.text-button:hover {
		color: var(--color-red-ink);
	}

	.drain {
		display: block;
		height: 1px;
		background: var(--color-ink);
		transform-origin: left;
		animation-name: drain;
		animation-timing-function: linear;
		animation-fill-mode: forwards;
	}

	@keyframes drain {
		from {
			transform: scaleX(1);
		}
		to {
			transform: scaleX(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.drain {
			animation: none;
		}
	}

	.turn-on {
		min-height: 44px;
		color: var(--color-accent-ink);
		text-decoration: underline;
		text-decoration-thickness: 2px;
		text-underline-offset: 0.2em;
		cursor: pointer;
	}
</style>
