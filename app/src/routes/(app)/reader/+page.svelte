<script lang="ts">
import {
	DOCUMENT_FORMAT_VERSION,
	type Document,
	type Position,
} from "@speeedy/contracts";
import { onDestroy, onMount, tick } from "svelte";
import { awayLongEnough, catchUpPassage } from "#lib/ai/catch-up.ts";
import { aiFeatures } from "#lib/ai/features.svelte.ts";
import { deviceStorage } from "#lib/device-storage.ts";
import { startLegacyImport } from "#lib/legacy-import/start.ts";
import { library, recoverPositions } from "#lib/library/instance.ts";
import { createPositionKeeper } from "#lib/library/pending-position.ts";
import {
	createPositionSaver,
	type PositionSaver,
} from "#lib/library/position-saver.ts";
import { progressTracker } from "#lib/library/progress.ts";
import type { Sample } from "#lib/library/samples.ts";
import {
	type DocumentMeta,
	type DocumentSource,
	effectiveLanguage,
} from "#lib/library/store.ts";
import { documentTitle } from "#lib/library/title.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { consumeLaunchFiles, type LaunchQueue } from "#lib/pwa/launch.ts";
import { readShareTarget } from "#lib/pwa/share-target.ts";
import {
	handOff,
	leaveNotice,
	type Practice,
	type PracticeHandoff,
	takeHandoff,
} from "#lib/reader/handoff.ts";
import { type Chapter, chapterList } from "#lib/reader/navigation.ts";
import {
	BUILD_FAILED,
	type Built,
	createReaderLoader,
	type ReaderSource,
} from "#lib/reader/open.ts";
import { listenForOpenDocument } from "#lib/reader/open-request.ts";
import { loadReaderSettings } from "#lib/reader/prefs.ts";
import ReaderShell from "#lib/reader/ReaderShell.svelte";
import { type Reading, startReading } from "#lib/reader/reading.ts";
import { type ReaderSettings, withPreset } from "#lib/reader/settings.ts";
import {
	applyUrlHints,
	mergeUrlHints,
	parseUrlHints,
	type UrlHints,
} from "#lib/reader/url-hints.ts";
import { startSurveys } from "#lib/surveys/instance.ts";
import { libraryChanged } from "#lib/sync/changes.ts";
import { onSync, takeMove } from "#lib/sync/events.ts";
import { fetchDocument, pullSync } from "#lib/sync/instance.ts";
import { goto, replaceState } from "$app/navigation";
import { navigating, page } from "$app/state";

const loader = createReaderLoader();
let saver: PositionSaver | undefined;
/** The reader has left /reader: what is still on its way must not pull them back. */
let gone = false;
onDestroy(() => {
	gone = true;
	session?.reading.dispose();
	saver?.dispose();
	loader.dispose();
});

let opening = false;
/** The Library document being read, whose Position is saved and synced. */
let keptId: string | undefined;
/** Sync moved the open document: where the reader was before, for "Go back". */
let moved = $state.raw<Position>();
// The reader's settings are kept on this device, across texts and visits. The shell saves
// each change the reader makes; a page preset or URL hint applies for this text only.
const savedSettings = loadReaderSettings(deviceStorage());
const pageHints = parseUrlHints(page.url.search);
let urlHints = $state<UrlHints>(pageHints);
let settings = $state<ReaderSettings>(applyUrlHints(savedSettings, pageHints));
let failed = $state(false);
/**
 * The current document came from the account and its text has not arrived (ticket 55): it is
 * being fetched, or the device could not fetch it.
 */
/**
 * A document from the account whose text is not here: on its way, not downloaded yet
 * (offline), gone from the account before it arrived, or in a format this app cannot read.
 */
let awaiting = $state<"getting" | "missing" | "gone" | "newer">();

/** Why an awaited text cannot be fetched, or undefined when it can be. */
const unreachableText = (meta: DocumentMeta | null) =>
	meta?.textGone
		? ("gone" as const)
		: meta?.newerFormat !== undefined &&
				meta.newerFormat > DOCUMENT_FORMAT_VERSION
			? ("newer" as const)
			: undefined;
let session = $state.raw<{
	reading: Reading;
	document: Document;
	chapters: Chapter[];
	title: string | null;
	source: DocumentSource;
	practice?: PracticeHandoff["practice"];
	/** The language tag the text is read in, `und` when unknown. */
	language: string;
	/** The content hash of a document in the Library, which saved quizzes are kept under. */
	contentHash?: string;
	catchUpAt?: Position;
}>();

/** Reading starts from the Position the Library holds, unless that was the end. */
const resumeAt = (position: Position, progress: number) =>
	progress <= 0 || progress >= 1 ? undefined : position;

/** Stop reading the current text and keep its Position. */
function stopReading() {
	session?.reading.dispose();
	session = undefined;
	saver?.dispose();
	saver = undefined;
	keptId = undefined;
	moved = undefined;
}

// Sync brought a later Position for the open document from another device: a paused reader
// moves there and is told so, with a way back. A playing reader keeps reading, and its own
// next save is the later one. A move made before the document opened (the app-open pull)
// is told when it opens.
function showMove() {
	const engine = session?.reading.engine;
	if (!keptId || !engine) return;
	const move = takeMove(keptId);
	// Reading here goes on, and is later than the read that moved it.
	if (!move || engine.playing) return;
	const here = engine.position;
	const to = move.to.position;
	if (here?.block !== to.block || here.offset !== to.offset) engine.seek(to);
	moved = move.from.position;
}

onMount(() =>
	onSync((event) => {
		if (event.kind === "outcome") showMove();
	}),
);

// The Command Palette can open another Library document while /reader stays mounted.
onMount(() =>
	listenForOpenDocument(() => {
		if (gone || opening) return;
		stopReading();
		awaiting = undefined;
		void restore().finally(() => toLibrary());
	}),
);

function goBack() {
	const back = moved;
	moved = undefined;
	if (back) session?.reading.engine.seek(back);
}

/** Show a Timeline. A document in the Library also gets its Position saved as it is read. */
function show(
	built: Built,
	document: Document,
	title: string | null,
	source: DocumentSource,
	language: string,
	place?:
		| { id: string; contentHash: string; practice?: Practice; away: boolean }
		| Pick<PracticeHandoff, "practice">,
	startAt?: Position,
) {
	stopReading();
	const kept = place && "id" in place ? place : undefined;
	if (kept) {
		const store = library();
		const { id, contentHash } = kept;
		saver = createPositionSaver({
			// The hash keeps the save on this text, should Sync re-key it while it is open.
			save: (position, progress) =>
				store.savePosition(id, position, progress, contentHash),
			progress: progressTracker(document),
			keeper: createPositionKeeper(deviceStorage(), id, Date.now, contentHash),
			// A pause's Position is in the Library: Sync pushes it.
			onSaved: (final) => {
				if (final) libraryChanged("pause");
			},
		});
		keptId = id;
		// A document opened: Sync pulls, in case it was read further on another device.
		void pullSync();
	}
	failed = false;
	const chapters = chapterList(document);
	session = {
		title,
		source,
		language,
		document,
		chapters,
		practice: place?.practice,
		contentHash: kept?.contentHash,
		// Catch me up is offered only while its flag is on as the document opens, and only
		// when there is a passage to send.
		catchUpAt:
			aiFeatures.catchUp &&
			kept?.away &&
			!kept.practice &&
			startAt &&
			catchUpPassage(document, chapters, startAt) !== undefined
				? startAt
				: undefined,
		reading: startReading({
			timeline: built.timeline,
			settings,
			client: built.client,
			documentId: kept?.id ?? null,
			source,
			chapters: chapters.map((chapter) => chapter.position),
			startAt,
			onposition: saver?.record,
			onError: () => {
				failed = true;
			},
		}),
	};
	showMove();
}

/**
 * With no text to read, /reader has nothing to show: reading starts in the Library, which
 * also shows `why`. Nothing happens while another text is on its way or the reader is
 * already going somewhere else.
 */
function toLibrary(why?: string) {
	if (gone || session || opening || awaiting) return;
	const next = navigating.to?.url.pathname;
	if (next && next !== page.url.pathname) return;
	if (why) leaveNotice(why);
	void goto(localizeHref("/library"), { replaceState: true });
}

/** What a share sheet adds to the text: the page's title and address, kept on this device. */
type Shared = { title: string | null; sourceUrl: string | null };

/** A document that ships with the app is already parsed: only its Timeline is built. */
async function openSample(sample: Sample) {
	const built = await loader.build(
		sample.document,
		{ language: sample.language },
		settings,
	);
	return built
		? {
				ok: true as const,
				...built,
				title: sample.title,
				document: sample.document,
				language: sample.language,
			}
		: { ok: false as const, message: BUILD_FAILED };
}

async function open(
	source: ReaderSource | { kind: "sample"; sample: Sample },
	from: DocumentSource = "own",
	shared?: Shared,
) {
	opening = true;
	const result =
		source.kind === "sample"
			? await openSample(source.sample)
			: await loader.open(source, settings);
	if (!result.ok) {
		opening = false;
		toLibrary(result.message);
		return;
	}
	try {
		await recoverPositions();
		const store = library();
		const { meta, duplicate } = await store.addDocument({
			document: result.document,
			title: documentTitle(shared?.title || result.title, result.document),
			language: result.language,
			source: from,
			sourceUrl: shared?.sourceUrl ?? null,
		});
		await store.setCurrent(meta.id);
		const kept = {
			id: meta.id,
			contentHash: meta.contentHash,
			away: awayLongEnough(meta, Date.now()),
		};
		const startAt = duplicate
			? resumeAt(meta.position, meta.progress)
			: undefined;
		// A text that is already in the Library carries on from its Position.
		const resumed = startAt
			? await loader.build(
					result.document,
					{ language: effectiveLanguage(meta), anchor: startAt },
					settings,
				)
			: null;
		show(
			resumed ?? result,
			result.document,
			meta.title,
			meta.source,
			effectiveLanguage(meta),
			kept,
			startAt,
		);
	} catch {
		// The Library is out of reach (private window, storage blocked): read without keeping.
		show(result, result.document, result.title, from, result.language);
	}
	opening = false;
}

/**
 * Open the document the Library holds as current, at its Position. A Lesson's `practice` rides
 * along without changing how the document is kept.
 */
async function restore(practice?: Practice) {
	try {
		await startLegacyImport();
		await recoverPositions();
		const store = library();
		const id = await store.currentId();
		if (!id || session) return;
		let loaded = await store.load(id);
		const held = loaded ? null : await store.get(id);
		if (!loaded && held?.awaitingText) {
			// Gone from the account, or too new to read: say so, and fetch nothing.
			awaiting = unreachableText(held);
			if (awaiting) return;
			// Not downloaded yet: fetch it first, or say it will come once online.
			awaiting = "getting";
			// The background download may bring it first: read the Library either way.
			await fetchDocument(id);
			loaded = await store.load(id);
			awaiting = loaded
				? undefined
				: (unreachableText(await store.get(id)) ?? "missing");
		}
		if (!loaded || session || gone) return;
		const { meta, document } = loaded;
		const away = awayLongEnough(meta, Date.now());
		const startAt = resumeAt(meta.position, meta.progress);
		const built = await loader.build(
			document,
			{ language: effectiveLanguage(meta), anchor: startAt },
			settings,
		);
		if (!built || session || gone) return;
		show(
			built,
			document,
			meta.title,
			meta.source,
			effectiveLanguage(meta),
			{ id, contentHash: meta.contentHash, practice, away },
			startAt,
		);
	} catch {
		// Nothing to resume: the Library shows why it cannot be read.
	}
}

// Only Listen on this page speaks with the on-device voice, whose rating is one of the surveys.
onMount(startSurveys);

// A hand-off takes precedence over restoring the current Library document.
onMount(() => {
	// The OS opened a file with the installed app (`file_handlers`, Chromium only). The file
	// can arrive after an empty reader has gone on to the Library: then it comes back.
	consumeLaunchFiles(
		(window as Window & { launchQueue?: LaunchQueue }).launchQueue,
		(file) => {
			if (!gone) {
				void open({ kind: "file", file });
				return;
			}
			handOff({ file, source: "own" });
			void goto(localizeHref("/reader"));
		},
	);
	const handed = takeHandoff();
	const queryHints = parseUrlHints(location.search);
	if (!handed) {
		const share = readShareTarget(location.search);
		if (share) {
			// A shared page or text arrives in the address (`share_target` is a GET). Take it
			// out of the bar, so a refresh or a copied address does not carry it.
			replaceState(location.pathname, page.state);
			if (share.kind === "link-only") {
				void tick().then(() => toLibrary(m.reader_link_only()));
				return;
			}
			urlHints = queryHints;
			settings = applyUrlHints(savedSettings, urlHints);
			void open({ kind: "text", text: share.text }, "own", {
				title: share.title,
				sourceUrl: share.url,
			});
			return;
		}
		urlHints = queryHints;
		settings = applyUrlHints(savedSettings, urlHints);
		void restore().finally(() => toLibrary());
		return;
	}
	if ("documentId" in handed) {
		// A Lesson on a document of the reader's own: it opens as it does from the Library.
		const { documentId, practice } = handed;
		void library()
			.setCurrent(documentId)
			.then(() => restore(practice))
			.catch(() => undefined)
			.finally(() => toLibrary());
		return;
	}
	if ("practice" in handed) {
		// Build directly. Practice never enters the Library or installs a Position saver.
		const { document, language, title, source, practice, hints } = handed;
		if (hints) urlHints = hints;
		opening = true;
		void loader.build(document, { language }, settings).then((built) => {
			opening = false;
			if (gone) return;
			if (built) show(built, document, title, source, language, { practice });
			else toLibrary(BUILD_FAILED);
		});
		return;
	}
	urlHints = mergeUrlHints(queryHints, handed.hints);
	settings = applyUrlHints(withPreset(savedSettings, handed.preset), urlHints);
	const source =
		"sample" in handed
			? { kind: "sample" as const, sample: handed.sample }
			: "file" in handed
				? { kind: "file" as const, file: handed.file }
				: { kind: "text" as const, text: handed.text };
	void open(source, handed.source);
});

/** Return a practice to its Lesson. Only New text clears the current Library document. */
async function leave() {
	session?.reading.engine.pause();
	if (session?.practice) {
		await goto(localizeHref(`/training/course/${session.practice.lesson}`), {
			replaceState: true,
		});
		return;
	}
	await library()
		.setCurrent(null)
		.catch(() => undefined);
	await goto(localizeHref("/library"));
}
</script>

<svelte:head>
	<title>{m.nav_reader()} - {m.site_name()}</title>
</svelte:head>

{#if session}
	{#key session.reading}
		<ReaderShell
			reading={session.reading}
			doc={session.document}
			contentHash={session.contentHash}
			catchUpAt={session.catchUpAt}
			chapters={session.chapters}
			title={session.title}
			source={session.source}
			language={session.language}
			bind:settings
			{savedSettings}
			hints={urlHints}
			{failed}
			practice={session.practice}
			onNewText={leave}
			moved={moved ? { onback: goBack } : undefined}
		/>
	{/key}
{:else if awaiting === "getting"}
	<section class="page-column pt-s-4" data-testid="reader-getting">
		<p class="label text-ink-2" role="status">{m.reader_getting_document()}</p>
	</section>
{:else if awaiting === "newer"}
	<section class="page-column pt-s-4 grid gap-s-2" data-testid="reader-newer-format">
		<p class="label text-ink-2" role="status">{m.reader_update_to_open()}</p>
		<a class="label underline" href={localizeHref("/library")}>{m.nav_library()}</a>
	</section>
{:else if awaiting === "gone"}
	<section class="page-column pt-s-4 grid gap-s-2" data-testid="reader-text-gone">
		<p class="label text-ink-2" role="status">{m.reader_text_gone()}</p>
		<a class="label underline" href={localizeHref("/library")}>{m.nav_library()}</a>
	</section>
{:else if awaiting === "missing"}
	<section class="page-column pt-s-4 grid gap-s-2" data-testid="reader-not-downloaded">
		<p class="label text-ink-2" role="status">{m.reader_not_downloaded()}</p>
		<a class="label underline" href={localizeHref("/library")}>{m.nav_library()}</a>
	</section>
{:else}
	<section class="page-column pt-s-4" data-testid="reader-opening">
		<p class="label" role="status">{m.reader_opening()}</p>
	</section>
{/if}
