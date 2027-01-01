<script lang="ts">
import {
	DOCUMENT_FORMAT_VERSION,
	type Document,
	hashDocument,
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
	textSpeed,
} from "#lib/library/store.ts";
import {
	createTextSpeedSaver,
	type TextSpeedSaver,
} from "#lib/library/text-speed-saver.ts";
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
import { isLoneWebAddress } from "#lib/reader/lone-link.ts";
import { type Chapter, chapterList } from "#lib/reader/navigation.ts";
import {
	BUILD_FAILED,
	type Built,
	createReaderLoader,
	type ReaderSource,
} from "#lib/reader/open.ts";
import { listenForOpenDocument } from "#lib/reader/open-request.ts";
import {
	type KeptText,
	type PastedPlace,
	undoPaste,
} from "#lib/reader/paste.ts";
import { loadReaderSettings } from "#lib/reader/prefs.ts";
import ReaderShell from "#lib/reader/ReaderShell.svelte";
import { type Reading, startReading } from "#lib/reader/reading.ts";
import {
	READER_PRESETS,
	type ReaderSettings,
	withPreset,
} from "#lib/reader/settings.ts";
import { speedInUse } from "#lib/reader/text-speed.ts";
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
import { type StartSaving, voiceCache } from "#lib/voice/audio-cache.ts";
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
	speeds?.dispose();
	loader.dispose();
});

let opening = false;
/** The Library document being read, whose Position is saved and synced. */
let keptId: string | undefined;
/** Its text's hash, so Undo after a paste reopens that same text. */
let keptHash: string | undefined;
/** Sync moved the open document: where the reader was before, for "Go back". */
let moved = $state.raw<Position>();
// The reader's settings are kept on this device, across texts and visits. The shell saves
// each change the reader makes; a page preset or URL hint applies for this text only.
const loadedSettings = loadReaderSettings(deviceStorage());
let savedSettings = $state.raw(loadedSettings);
const pageHints = parseUrlHints(page.url.search);
let urlHints = $state<UrlHints>(pageHints);
let settings = $state<ReaderSettings>(applyUrlHints(loadedSettings, pageHints));
/** This visit's own speed (a Share Link's or a page preset's): it wins over the Text Speed. */
let visitWpm: number | undefined = pageHints.settings.wpm;
/** The open text's own speed (Text Speed), or null while it follows the Usual Speed. */
let textWpm = $state<number | null>(null);
/** Keeps the open Library text's speed as the reader changes it. */
let speeds: TextSpeedSaver | undefined;

/**
 * The text about to be read: its speed is worked out before its Timeline is built, so the
 * Timeline is built at the speed it is read at. `null`: a text the Library does not hold.
 */
function followText(meta: Pick<DocumentMeta, "wpm"> | null) {
	savedSettings = loadReaderSettings(deviceStorage());
	textWpm = meta ? textSpeed(meta) : null;
	settings = {
		...settings,
		wpm: speedInUse({
			visit: visitWpm,
			text: textWpm,
			usual: savedSettings.wpm,
		}),
	};
}

/** What one visit adds to the reader's own settings: a Share Link's or a page preset's. */
type Visit = { visitWpm: number | undefined; urlHints: UrlHints };

/**
 * Read on the reader's own settings as saved now, with `visit` on top. Another text opens with
 * none: a Share Link's speed and hints were for its own text, and its link cue goes.
 */
function readOn(
	visit: Visit = { visitWpm: undefined, urlHints: { settings: {} } },
) {
	visitWpm = visit.visitWpm;
	urlHints = visit.urlHints;
	savedSettings = loadReaderSettings(deviceStorage());
	settings = applyUrlHints(savedSettings, urlHints);
}

/** The reader changed the text's speed: one not in the Library keeps it for this visit. */
function setTextSpeed(wpm: number | null) {
	textWpm = wpm;
	speeds?.set(wpm);
}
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
	/** Saves the voice's audio as this text's: see `voiceCache.opening`. */
	saveAudio: StartSaving;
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
	speeds?.dispose();
	speeds = undefined;
	keptId = undefined;
	keptHash = undefined;
	moved = undefined;
	// Another text opened: what a paste offered was about the one before.
	stopPlayWatch?.();
	stopPlayWatch = undefined;
	undo = undefined;
	pasteError = undefined;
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
	// Not the reader moving: a pause counts from when the other device saved this Position.
	session?.reading.pauses.moveTo(move.to.position, move.at);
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
		readOn();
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
	saveAudio: StartSaving,
	place?:
		| { id: string; contentHash: string; practice?: Practice; away?: boolean }
		| Pick<PracticeHandoff, "practice">,
	startAt?: Position,
	/** When `startAt` was saved, so a long pause since then goes back to its sentence. */
	stoppedAt?: number,
) {
	// Left during an import or a rebuild: nothing may start reading after the page is gone.
	if (gone) return;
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
		// A Lesson's speeds stay in the Lesson: nothing keeps them with the text.
		if (!kept.practice)
			speeds = createTextSpeedSaver({
				id,
				contentHash,
				storage: deviceStorage(),
				save: (wpm, changedAt) =>
					store.setTextSpeed(id, wpm, contentHash, { changedAt }),
			});
		keptId = id;
		keptHash = contentHash;
		// A document opened: Sync pulls, in case it was read further on another device.
		void pullSync();
	}
	failed = false;
	saveAudio();
	const chapters = chapterList(document);
	session = {
		title,
		source,
		language,
		saveAudio,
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
			stoppedAt: stoppedAt && stoppedAt > 0 ? stoppedAt : null,
			onposition: saver?.record,
			onError: () => {
				failed = true;
			},
		}),
	};
	// What a paste said stays until the reader plays.
	stopPlayWatch = session.reading.engine.on("play", () => {
		undo = undefined;
		pasteError = undefined;
	});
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
	// Left while the text was read in: nothing more to show, nowhere to send the reader.
	if (gone) return;
	if (!result.ok) {
		opening = false;
		toLibrary(result.message);
		return;
	}
	await keepAndShow(result, from, result, shared);
	opening = false;
}

/** A text the parser made, ready to keep and read. */
type Parsed = { document: Document; title: string | null; language: string };

/**
 * Keep a parsed text in the Library and show it. One the Library already held carries on from
 * its Position, at its own speed. `built`: its Timeline at the current settings. Returns what
 * the Library holds for it, or null when the Library is out of reach.
 */
async function keepAndShow(
	parsed: Parsed,
	from: DocumentSource,
	built: Built,
	shared?: Shared,
): Promise<PastedPlace> {
	const saveAudio = await voiceCache.opening();
	try {
		await recoverPositions();
		const store = library();
		const { meta, duplicate } = await store.addDocument({
			document: parsed.document,
			title: documentTitle(shared?.title || parsed.title, parsed.document),
			language: parsed.language,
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
		const builtAt = settings.wpm;
		followText(meta);
		const resumed =
			startAt || settings.wpm !== builtAt
				? await loader.build(
						parsed.document,
						{ language: effectiveLanguage(meta), anchor: startAt },
						settings,
					)
				: null;
		show(
			resumed ?? built,
			parsed.document,
			meta.title,
			meta.source,
			effectiveLanguage(meta),
			saveAudio,
			kept,
			startAt,
			meta.positionChangedAt,
		);
		return { ...kept, duplicate };
	} catch {
		// The Library is out of reach (private window, storage blocked): read without keeping.
		// A speed the reader sets lasts for this visit.
		followText(null);
		show(
			built,
			parsed.document,
			parsed.title,
			from,
			parsed.language,
			saveAudio,
		);
		return null;
	}
}

/** The text open before a paste, and how it was read, for Undo to bring back. */
type Earlier = Visit & {
	kept?: KeptText;
	document: Document;
	title: string | null;
	source: DocumentSource;
	language: string;
	/** It was opened before the paste, so a clear since then still ends its saving. */
	saveAudio: StartSaving;
	/** Where the reader was when the paste replaced it, and when. */
	position: Position | undefined;
	at: number;
	textWpm: number | null;
};

/** A paste opened the text being read: Undo goes back to `earlier`. */
let undo = $state.raw<{ earlier: Earlier; pasted: PastedPlace }>();
/** Why the last paste could not be opened; the open text stays as it was. */
let pasteError = $state<string>();
/** Said to screen readers. Kept outside the reader, which is made anew for each text. */
let pasteStatus = $state("");
/** Stops clearing the paste's notices on Play, for the text being read. */
let stopPlayWatch: (() => void) | undefined;
/** Pastes take turns, and one overtaken by a later paste before its turn is dropped. */
let pastes: Promise<void> = Promise.resolve();
let latestPaste = 0;

async function announce(message: string) {
	pasteStatus = "";
	await tick();
	pasteStatus = message;
}

/**
 * Undo puts back how the earlier text was read: its visit's speed and link hints, and its own
 * speed, on the settings as saved now, so a setting changed since the paste stays changed.
 */
function readAsBefore(earlier: Earlier) {
	readOn(earlier);
	textWpm = earlier.textWpm;
	settings = {
		...settings,
		wpm: speedInUse({
			visit: visitWpm,
			text: textWpm,
			usual: savedSettings.wpm,
		}),
	};
}

const sameText = async (a: Document, b: Document) =>
	(await hashDocument(a)) === (await hashDocument(b));

/** A paste in the reader opens its text in place of the one being read. */
function paste(text: string) {
	const turn = ++latestPaste;
	pastes = pastes
		.then(() => (turn === latestPaste ? openPasted(text) : undefined))
		.catch(() => undefined);
}

async function openPasted(text: string) {
	const current = session;
	if (gone || opening || !current) return;
	const parsed = isLoneWebAddress(text)
		? { ok: false as const, message: m.reader_link_only() }
		: await loader.parse({ kind: "text", text }, settings);
	if (gone || opening || session !== current) return;
	if (!parsed.ok) {
		// A link, or text that cannot be read: the reader stays where it was.
		pasteError = parsed.message;
		void announce(parsed.message);
		return;
	}
	if (await sameText(parsed.document, current.document)) return;
	if (gone || opening || session !== current) return;
	// Prepared before anything changes, on the settings it opens with (as for a text opened
	// from the Command Palette): one that can't be prepared leaves the reading and the Library
	// as they were.
	const built = await loader.build(
		parsed.document,
		{ language: parsed.language },
		loadReaderSettings(deviceStorage()),
	);
	if (gone || opening || session !== current) return;
	if (!built) {
		pasteError = BUILD_FAILED;
		void announce(BUILD_FAILED);
		return;
	}
	const { engine } = current.reading;
	engine.pause();
	const earlier: Earlier = {
		kept:
			keptId && keptHash ? { id: keptId, contentHash: keptHash } : undefined,
		document: current.document,
		title: current.title,
		source: current.source,
		language: current.language,
		saveAudio: current.saveAudio,
		position: engine.position,
		at: Date.now(),
		visitWpm,
		urlHints: $state.snapshot(urlHints),
		textWpm,
	};
	opening = true;
	readOn();
	const place = await keepAndShow(parsed, "own", built);
	opening = false;
	if (gone) return;
	undo = { earlier, pasted: place };
	void announce(m.reader_pasted());
}

/** Back to the text open before the paste, where the reader left it, paused. */
async function undoLastPaste() {
	const held = undo;
	if (!held || gone || opening) return;
	const { earlier, pasted } = held;
	opening = true;
	stopReading();
	readAsBefore(earlier);
	let kept = earlier.kept;
	let stayed = false;
	try {
		// Sync may have moved the earlier text to another ID since.
		const id = await undoPaste(library(), pasted, kept ?? null);
		kept = kept && id ? { ...kept, id } : undefined;
	} catch {
		// The earlier text still opens, for this visit. A pasted text the Library kept is still
		// there, and the reader is told.
		stayed = pasted !== null && !pasted.duplicate;
	}
	const built = await loader.build(
		earlier.document,
		{ language: earlier.language, anchor: earlier.position },
		settings,
	);
	opening = false;
	if (gone) return;
	if (!built) {
		toLibrary(BUILD_FAILED);
		return;
	}
	show(
		built,
		earlier.document,
		earlier.title,
		earlier.source,
		earlier.language,
		earlier.saveAudio,
		kept,
		earlier.position,
		earlier.at,
	);
	if (stayed) {
		pasteError = m.reader_paste_undo_failed();
		void announce(pasteError);
	}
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
		// Before the text is read: one read first could be removed, and the audio cleared, in
		// another tab without this page noticing.
		const saveAudio = await voiceCache.opening();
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
		followText(meta);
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
			saveAudio,
			{ id, contentHash: meta.contentHash, practice, away },
			startAt,
			meta.positionChangedAt,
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
			visitWpm = urlHints.settings.wpm;
			settings = applyUrlHints(savedSettings, urlHints);
			void open({ kind: "text", text: share.text }, "own", {
				title: share.title,
				sourceUrl: share.url,
			});
			return;
		}
		urlHints = queryHints;
		visitWpm = urlHints.settings.wpm;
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
		textWpm = null;
		opening = true;
		void Promise.all([
			loader.build(document, { language }, settings),
			voiceCache.opening(),
		]).then(([built, saveAudio]) => {
			opening = false;
			if (gone) return;
			if (built)
				show(built, document, title, source, language, saveAudio, {
					practice,
				});
			else toLibrary(BUILD_FAILED);
		});
		return;
	}
	urlHints = mergeUrlHints(queryHints, handed.hints);
	visitWpm =
		urlHints.settings.wpm ??
		(handed.preset ? READER_PRESETS[handed.preset].wpm : undefined);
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

<p role="status" class="sr-only" data-testid="paste-status">{pasteStatus}</p>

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
			textSpeed={textWpm}
			ontextspeed={setTextSpeed}
			onNewText={leave}
			moved={moved ? { onback: goBack } : undefined}
			onpastetext={paste}
			pasted={undo
				? {
						onundo: () => void undoLastPaste(),
						ondismiss: () => (undo = undefined),
					}
				: undefined}
			pasteError={pasteError
				? { message: pasteError, ondismiss: () => (pasteError = undefined) }
				: undefined}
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
