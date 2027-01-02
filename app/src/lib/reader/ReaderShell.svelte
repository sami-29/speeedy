<script lang="ts">
import type { Document, Position } from "@speeedy/contracts";
import {
	type BackUnit,
	frameAtPosition,
	sentenceBounds,
} from "@speeedy/engine";
import { onDestroy, onMount, tick, untrack } from "svelte";
import { audio } from "#lib/audio/instance.ts";
import { attachReadingSound } from "#lib/audio/reading-sound.ts";
import { readerBridge } from "#lib/command/bridge.svelte.ts";
import FeedbackButton from "#lib/feedback/FeedbackButton.svelte";
import { highlightStore } from "#lib/highlights/instance.ts";
import {
	type Highlight,
	type HighlightRange,
	highlightAt,
	mergeHighlight,
	normalizeRange,
	sentenceRange,
	sortHighlights,
} from "#lib/highlights/model.ts";
import Icon from "#lib/Icon.svelte";
import { library } from "#lib/library/instance.ts";
import { progressSeeker } from "#lib/library/progress.ts";
import { UNDO_MS } from "#lib/library/store.ts";
import { m } from "#lib/paraglide/messages.js";
import { profile } from "#lib/profile/state.svelte.ts";
import Tooltip from "#lib/Tooltip.svelte";
import { trackEvent } from "#lib/telemetry.ts";
import PracticeStrip from "#lib/training/course/PracticeStrip.svelte";
import { catchUpPlace } from "../ai/catch-up.ts";
import { quizLanguage } from "../ai/passage-text.ts";
import { loadAiHidden, saveAiHidden } from "../ai/prefs.ts";
import { deviceStorage, tabStorage } from "../device-storage.ts";
import { countWords } from "./blanks.ts";
import CatchUpPanel from "./CatchUpPanel.svelte";
import ChapterList from "./ChapterList.svelte";
import CheckPanel from "./CheckPanel.svelte";
import {
	type CheckWay,
	loadCheckOffered,
	saveCheckOffered,
} from "./check-prefs.ts";
import {
	backWordsName,
	modeName,
	rewindName,
	rewindWordsName,
	shortcutName,
} from "./copy.ts";
import { createCountdown } from "./countdown.ts";
import GoTo from "./GoTo.svelte";
import type { PracticeHandoff } from "./handoff.ts";
import "./display/display.css";
import { loadFocusOnPlay, saveFocusOnPlay } from "./focus.ts";
import {
	loadPrefs as loadListenPrefs,
	savePrefs as saveListenPrefs,
	withView,
} from "./listen/prefs.ts";
import { listenView } from "./listen/view-choice.svelte.ts";
import {
	DEFAULT_MODE_ID,
	type ModeId,
	pausesWhenHidden,
	readerModes,
	settingsShown,
	voiceSwitch,
} from "./modes.ts";
import type { Chapter } from "./navigation.ts";
import { pauseWhenHidden } from "./pacer/hidden.ts";
import {
	createPassageTracker,
	type Offer,
	type PassageTracker,
} from "./passage.ts";
import { pastedText } from "./paste.ts";
import { pointerWakes } from "./pointer-wake.ts";
import { followPomodoro } from "./pomodoro/follow.ts";
import PomodoroBreak from "./pomodoro/PomodoroBreak.svelte";
import PomodoroTimer from "./pomodoro/PomodoroTimer.svelte";
import { createWallClock, type PomodoroState } from "./pomodoro/timer.ts";
import {
	loadReaderMode,
	loadReaderSettings,
	saveChangedReaderSettings,
	saveReaderMode,
} from "./prefs.ts";
import { type PresetSource, presetChanges } from "./presets.ts";
import type { Reading } from "./reading.ts";
import { type Remaining, remaining } from "./remaining.ts";
import SeekBar from "./SeekBar.svelte";
import SessionEnd from "./SessionEnd.svelte";
import SettingsPanel from "./SettingsPanel.svelte";
import Shortcuts from "./Shortcuts.svelte";
import SpeedZones from "./SpeedZones.svelte";
import { selectionRange } from "./selection.ts";
import { createSessionFinish, type Finish } from "./session-finish.ts";
import {
	DEFAULT_READER_SETTINGS,
	enginePatch,
	type ReaderSettings,
} from "./settings.ts";
import {
	commandForKey,
	nextMode,
	REWINDS,
	type ReaderCommand,
	SKIPS,
	WORD_REWIND,
} from "./shortcuts.ts";
import { recordSyncedChanges } from "./synced-settings.ts";
import { positionAt } from "./tap.ts";
import { speedInUse } from "./text-speed.ts";
import { applyTint } from "./tint/apply.ts";
import { type UrlHintKey, type UrlHints, urlHintKeys } from "./url-hints.ts";
import {
	editVisit,
	offersUsualSpeed,
	resetSettings,
	resetVisit,
	useForNewTexts,
	type VisitEdit,
	type VisitState,
} from "./visit-settings.ts";
import WpmSlider from "./WpmSlider.svelte";
import { clampWpm } from "./wpm.ts";

let {
	reading,
	doc,
	contentHash,
	catchUpAt,
	chapters,
	title,
	source,
	language,
	settings = $bindable(),
	savedSettings,
	hints,
	failed = false,
	onNewText,
	practice,
	moved,
	textSpeed = null,
	ontextspeed,
	onpastetext,
	pasted,
	pasteError,
}: {
	reading: Reading;
	/** The text being read, for the seek bar and the paused text. */
	doc: Document;
	/** The document's content hash when it is in the Library: saved quizzes are kept under it. */
	contentHash?: string;
	/** The saved place on an eligible opening, before Sync or the timeline can move it. */
	catchUpAt?: Position;
	/** Its chapters, from the headings. */
	chapters: readonly Chapter[];
	title: string | null;
	/** Where the text came from, for the page to tell apart. */
	source: string;
	/** BCP 47 tag of the text, `und` when it is not known. */
	language: string;
	settings: ReaderSettings;
	/** The reader's persisted baseline, separate from Visit-only URL hints. */
	savedSettings: ReaderSettings;
	/** Visit-only URL hints applied to this reading. */
	hints?: UrlHints;
	failed?: boolean;
	onNewText: () => void;
	practice?: PracticeHandoff["practice"];
	/** Sync moved this text's Position: the reader can go back to where they were. */
	moved?: { onback: () => void };
	/** The text's own speed as it opened, or null while it follows the Usual Speed. */
	textSpeed?: number | null;
	/** The reader set the text's own speed: the page keeps it with the text. */
	ontextspeed?: (wpm: number | null) => void;
	/** The reader pasted text on the reader: the page opens it in place of this one. */
	onpastetext?: (text: string) => void;
	/** A paste opened this text: Undo goes back to the one before. */
	pasted?: { onundo: () => void; ondismiss: () => void };
	/** Why the last paste could not be opened. */
	pasteError?: { message: string; ondismiss: () => void };
} = $props();

const modes = readerModes.modes();
const initialHints = untrack(() => hints);
const initialSaved = untrack(() => savedSettings);
// A new visit opens in the first Reading Mode, as it always has. The mode the reader picks
// is still stored, so a Share Link can carry it, but it does not choose the opening mode.
const baselineMode: ModeId = modes[0]?.id ?? DEFAULT_MODE_ID;
const loadedMode = untrack(() => loadReaderMode(deviceStorage()));
const hintedMode =
	initialHints?.mode && modes.some((entry) => entry.id === initialHints.mode)
		? initialHints.mode
		: undefined;
let savedModeId = $state<ModeId>(
	modes.some((entry) => entry.id === loadedMode) ? loadedMode : baselineMode,
);
let modeHint = $state<ModeId | undefined>(hintedMode);
let modeId = $state<ModeId>(hintedMode ?? baselineMode);
const mode = $derived(readerModes.get(modeId));

// The saved baseline is what the reader keeps across visits; URL overrides apply to this
// Visit only until the reader edits an overridden setting or resets to their own.
let saved = $state<ReaderSettings>({ ...initialSaved });
let overridden = $state<UrlHintKey[]>(urlHintKeys(initialHints));
// The open text's own speed (its Text Speed): every speed control here writes it, and only
// "Use for new texts too" moves the Usual Speed (`saved.wpm`).
let text = $state<number | null>(untrack(() => textSpeed));
// A Lesson's speeds, and any speed in Training, never change either speed.
const visitOnly: (keyof ReaderSettings)[] = untrack(() =>
	practice ? ["wpm"] : [],
);
const visitState = (): VisitState => ({
	saved,
	active: settings,
	overridden,
	mode: modeHint,
	text,
});
const offersUsual = $derived(
	!practice &&
		offersUsualSpeed({
			saved,
			active: settings,
			overridden,
			mode: modeHint,
			text,
		}),
);
// Said to a screen reader when the button has made the Usual Speed the text's speed.
let usualStatus = $state("");
const urlHintsActive = $derived(
	overridden.length > 0 || modeHint !== undefined,
);
const hintSummary = $derived.by(() => {
	const parts: string[] = [];
	if (overridden.includes("wpm")) {
		parts.push(`${settings.wpm} ${m.reader_wpm_unit()}`);
	}
	if (modeHint !== undefined) parts.push(modeName(modeHint));
	if (overridden.includes("punctuationPauses")) {
		parts.push(m.preset_steady());
	}
	return parts.join(" · ");
});
// A mode that is paced by a voice has no reading speed: the controls for it are left out.
const usesWpm = $derived(mode?.settingsUsed.includes("wpm") ?? true);

// The Pomodoro timer, while the reader has it on. It is kept for this tab, so a new text or
// a refresh carries on with the same round or break. Made before the mode view, so a break
// in progress holds the text from the start.
let timer = $state.raw<PomodoroState>();
const onBreak = $derived(timer !== undefined && timer.phase !== "focus");
const pomodoro = followPomodoro({
	engine: () => reading.engine,
	clock: createWallClock,
	settings: () => settings,
	storage: tabStorage(),
	onchime: (phase) => audio().chime(phase),
	onchange: (state) => {
		timer = state;
	},
});
onDestroy(() => pomodoro.dispose());

// A text opens paused, on its first word or where the reader left it, and waits for Play,
// Space or a tap on the reading area. After a switch, the next mode plays if the last one was.
let autoplay = $state(false);

// Only RSVP counts in: the count takes the place of its word.
const usesCountdown = $derived(
	mode?.settingsUsed.includes("countdown") ?? false,
);
// The number on show while the start countdown runs, or null.
let count = $state<number | null>(null);
const countdown = createCountdown({
	oncount: (next) => {
		count = next;
	},
	ondone: () => reading.engine.play(),
});

let playing = $state(false);
// A pause can come before the first Session is saved. Wait for the profile
// to load before offering a hint, so returning readers never see it flash.
let started = $state(false);
const firstSession = $derived(
	!started && profile.loaded && profile.since === undefined,
);
let helpOpen = $state(false);
let settingsOpen = $state(false);
let modeSwitch = $state<HTMLDivElement>();
let settingsButton: HTMLButtonElement | undefined = $state();
let awake = $state(false);
let tabPaused = $state(false);
let toggle: HTMLButtonElement | undefined;

// Check yourself: the stretch just read, and the button it earns on a pause or at the end.
// The offer is worked out when the reader pauses, jumps or finishes, never while words play.
let passages: PassageTracker | undefined;
let checkOffered = $state(true);
// "Hide AI features": no AI control is shown, on this device.
let aiHidden = $state(loadAiHidden(deviceStorage()));
let reminderButton = $state<HTMLButtonElement>();
let reminderAt = $state.raw<Position>();
const reminderLanguage = $derived(
	!aiHidden && catchUpAt && !started ? quizLanguage(language) : undefined,
);
async function closeReminder() {
	reminderAt = undefined;
	await tick();
	reminderButton?.focus();
}
/** Play from the reminder: the keyboard goes to Play first, as Keep reading does. */
async function playFromReminder() {
	reminderAt = undefined;
	await tick();
	toggle?.focus();
	togglePlay();
}
/** The reminder ends at the earlier of the place now and the place saved on opening. */
function openReminder() {
	if (catchUpAt) reminderAt = catchUpPlace(reading.engine.position, catchUpAt);
}
let offer = $state.raw<Offer>();
let frequencies = $state.raw<ReadonlyMap<string, number>>();
let checking = $state.raw<Offer>();
// The offers already counted, so opening the same passage again adds nothing.
let openedOffer: Offer | undefined;
let finishedOffer: Offer | undefined;
let checkPanel = $state<ReturnType<typeof CheckPanel>>();
let checkButton: HTMLButtonElement | undefined = $state();

function refreshOffer() {
	offer = checkOffered ? passages?.offer() : undefined;
	if (!offer) return;
	if (passages?.countOffer()) trackEvent("check_shown", {});
	counting ??= countWords(doc.blocks, language);
	if (!frequencies && !countTimer) countBatch();
}

// Count the document's words once, in small batches, and only when a check is first offered.
let counting: ReturnType<typeof countWords> | undefined;
let countTimer: ReturnType<typeof setTimeout> | undefined;
function countBatch() {
	countTimer = setTimeout(() => {
		const next = counting?.next();
		if (next?.done) frequencies = next.value;
		else countBatch();
	}, 0);
}

$effect(() => {
	checkOffered;
	untrack(refreshOffer);
});

function setCheckOffered(on: boolean) {
	checkOffered = on;
	saveCheckOffered(deviceStorage(), on);
}

function setAiHidden(hidden: boolean) {
	aiHidden = hidden;
	if (hidden) reminderAt = undefined;
	saveAiHidden(deviceStorage(), hidden);
}

function openCheck() {
	if (!offer) return;
	// The 3 minutes start over from here, whatever the reader does in the panel.
	passages?.checked();
	checking = offer;
	if (openedOffer !== offer) trackEvent("check_opened", {});
	openedOffer = offer;
}

function finishCheck(way: CheckWay) {
	if (finishedOffer !== checking) trackEvent("check_finished", { way });
	finishedOffer = checking;
}

/** Close the panel: back to the button, or to Play when the button is gone or reading goes on. */
async function closeCheck(to: "button" | "play" = "button") {
	checking = undefined;
	await tick();
	(to === "button" && checkButton ? checkButton : toggle)?.focus();
}

async function keepReading() {
	await closeCheck("play");
	togglePlay();
}

/** Quiz me's link to a proving sentence: close the panel and stop at that place. */
async function jumpToSentence(at: Position) {
	await closeCheck("play");
	beforeSeek();
	reading.engine.seek(at);
}

async function readAgain() {
	const at = checking?.passage.start;
	await closeCheck("play");
	if (!at) return;
	beforeSeek();
	reading.engine.seek(at);
	togglePlay();
}

// The speaker button mirrors the sound's mute, which the settings can change too. The
// status line says what a press or Shift+S did, for a reader who does not see the icon.
let muted = $state(false);
let muteStatus = $state("");

function toggleMute() {
	const sound = audio();
	sound.setMuted(!sound.prefs.muted);
	muteStatus = sound.prefs.muted
		? m.sound_muted_status()
		: m.sound_unmuted_status();
}

// The focus state leaves only the reading surface on screen. Pause, a tap, F or Escape
// bring the controls back; the reader can have Play enter it, and that choice is remembered.
let focused = $state(false);
let focusOnPlay = $state(false);
let focusStart = $state<HTMLElement>();
// Set when a tap brought the controls back from the focus state: that tap does nothing else.
let tapLeftFocus = false;

async function enterFocus() {
	if (focused) return;
	focused = true;
	settingsOpen = false;
	// The control that had keyboard focus is about to be hidden. Park focus just before the
	// leave button: Space still plays or pauses, and the next Tab reaches that button. A bare
	// blur would leave Tab starting from the hidden control.
	const active = document.activeElement;
	if (active instanceof HTMLElement && active.closest("[data-chrome]")) {
		await tick();
		focusStart?.focus();
	}
}

/**
 * Bring the controls back. After a key, keyboard focus returns to Play/Pause, where it was
 * before the controls went; a tap leaves it where the pointer put it.
 */
async function leaveFocus(by: "key" | "pointer" = "key") {
	if (!focused) return;
	// Bringing the controls back stops a count that was started in the focus state.
	countdown.cancel();
	const needsRefocus =
		by === "key" &&
		(document.activeElement === document.body ||
			document.activeElement === focusStart ||
			document.activeElement?.closest("[data-focus-leave]") != null);
	focused = false;
	if (needsRefocus) {
		await tick();
		toggle?.focus();
	}
}

function toggleFocus() {
	if (focused) void leaveFocus();
	else void enterFocus();
}

function setFocusOnPlay(on: boolean) {
	focusOnPlay = on;
	saveFocusOnPlay(deviceStorage(), on);
}

// While a word plays, or the start countdown runs, the reading is all there is on screen:
// the chrome steps out, and comes back for a moment after any key or touch, and under the
// pointer or the keyboard's focus (app.css). Pausing brings it all back.
const running = $derived(playing || count !== null);
const reminderOpen = $derived(
	Boolean(reminderAt && reminderLanguage && contentHash && !running),
);
const quiet = $derived(running && !awake);
let wakeTimer: ReturnType<typeof setTimeout> | undefined;
const WAKE_MS = 2500;

function wake() {
	awake = true;
	clearTimeout(wakeTimer);
	wakeTimer = setTimeout(() => {
		awake = false;
	}, WAKE_MS);
}

// A video player's rule: any real pointer movement brings the whole chrome back at once, and
// it steps out again a moment after the pointer stops. The per-element `:hover` in app.css
// revealed one control at a time while the words played, which is disorienting to read over.
// Keys and taps already wake it; this adds the pointer, once it moves more than 3px so a
// resting pointer on a vibrating desk cannot flash the controls.
onMount(() => {
	let lastPointer: { x: number; y: number } | undefined;
	const wakeOnPointer = (event: PointerEvent) => {
		const next = { x: event.clientX, y: event.clientY };
		const wakes = pointerWakes(lastPointer, next);
		lastPointer = next;
		if (wakes && running) wake();
	};
	window.addEventListener("pointermove", wakeOnPointer, { passive: true });
	return () => window.removeEventListener("pointermove", wakeOnPointer);
});

// Where the reader is, in words, and how long the rest takes. It shows while paused, so it
// is worked out when the reader stops or moves, never while the words play.
let place = $state.raw<Remaining>({ word: 0, words: 0, ms: 0 });
// The speed `place.ms` is in, so a change of speed while paused shows at once.
let placeWpm = $state(0);

// Highlights: persisted in their own database under `contentHash`, shown in paused full text,
// created/joined while paused, and removable with Undo.
const canHighlight = $derived(!practice && doc.blocks.length > 0);
let highlights = $state.raw<Highlight[]>([]);
let cursorFrame = $state.raw<HighlightRange | null>(null);
let selectedRange = $state.raw<HighlightRange | null>(null);
let inspectedHighlightId = $state<string | undefined>(undefined);
let highlightFeedback = $state<"added" | "joined" | "exists" | undefined>(
	undefined,
);
let deletedHighlight = $state.raw<Highlight | undefined>(undefined);
let deleteUndoTimer: ReturnType<typeof setTimeout> | undefined;
let highlightStatus = $state("");
let highlightButton = $state<HTMLButtonElement>();
let highlightRemoveButton = $state<HTMLButtonElement>();
let highlightUndoButton = $state<HTMLButtonElement>();

const activeHighlight = $derived.by(() => {
	if (!canHighlight || running) return undefined;
	if (inspectedHighlightId) {
		const inspected = highlights.find(
			(each) => each.id === inspectedHighlightId,
		);
		if (inspected) return inspected;
	}
	if (!cursorFrame) return undefined;
	return highlightAt(highlights, cursorFrame);
});

async function announceHighlight(message: string) {
	highlightStatus = "";
	await tick();
	highlightStatus = message;
}

function readPaneSelection(): HighlightRange | null {
	if (!canHighlight || running) return null;
	const pane = document.querySelector("[data-reading-area] [data-seekable]");
	if (!pane) return null;
	return selectionRange(document, pane, doc);
}

function markRange(raw: HighlightRange) {
	if (!canHighlight || running) return;
	const normalized = normalizeRange(doc, raw);
	if (!normalized) return;
	clearTimeout(deleteUndoTimer);
	deletedHighlight = undefined;
	const hash = contentHash ?? "";
	const result = mergeHighlight(highlights, {
		contentHash: hash,
		range: normalized,
		now: Date.now(),
		newId: () => crypto.randomUUID(),
	});
	highlights = result.list;
	inspectedHighlightId = result.highlight.id;
	highlightFeedback = !result.changed
		? "exists"
		: result.merged
			? "joined"
			: "added";
	void announceHighlight(
		highlightFeedback === "joined"
			? m.reader_highlight_joined()
			: highlightFeedback === "added"
				? m.reader_highlight_added()
				: m.reader_highlight_exists(),
	);
	if (result.changed) {
		trackEvent("highlight_made", {});
		if (contentHash) {
			void highlightStore().replaceForHash(
				contentHash,
				result.removedIds,
				result.highlight,
			);
		}
	}
}

function highlightCurrentSentence() {
	if (!canHighlight || running) return;
	const range = sentenceRange(
		reading.engine.timeline.frames,
		reading.engine.index,
	);
	if (range) markRange(range);
}

async function highlightCurrentSelection() {
	if (!canHighlight || running) return;
	const range = readPaneSelection() ?? selectedRange;
	if (!range) return;
	const wasOnSelectionButton =
		document.activeElement?.getAttribute("data-testid") ===
		"highlight-selection";
	window.getSelection()?.removeAllRanges();
	selectedRange = null;
	markRange(range);
	if (wasOnSelectionButton) {
		await tick();
		(highlightRemoveButton ?? highlightButton ?? toggle)?.focus();
	}
}

async function triggerHighlight() {
	if (!canHighlight || running) return;
	const range = readPaneSelection() ?? selectedRange;
	if (range) {
		await highlightCurrentSelection();
	} else {
		highlightCurrentSentence();
	}
}

async function expireHighlightUndo() {
	const wasOnUndo = document.activeElement === highlightUndoButton;
	deletedHighlight = undefined;
	if (wasOnUndo) {
		await tick();
		(highlightButton ?? toggle)?.focus();
	}
}

async function removeHighlight(target: Highlight) {
	const hadFocus =
		document.activeElement === highlightRemoveButton ||
		document.activeElement?.closest('[data-testid="highlight-notice"]') !==
			null;
	highlights = highlights.filter((each) => each.id !== target.id);
	if (inspectedHighlightId === target.id) inspectedHighlightId = undefined;
	highlightFeedback = undefined;
	if (contentHash) void highlightStore().remove(target.id);
	clearTimeout(deleteUndoTimer);
	deletedHighlight = target;
	deleteUndoTimer = setTimeout(() => void expireHighlightUndo(), UNDO_MS);
	void announceHighlight(m.reader_highlight_deleted());
	if (hadFocus) {
		await tick();
		(highlightUndoButton ?? highlightButton ?? toggle)?.focus();
	}
}

async function undoDeleteHighlight() {
	const target = deletedHighlight;
	if (!target) return;
	const hadFocus = document.activeElement === highlightUndoButton;
	clearTimeout(deleteUndoTimer);
	deletedHighlight = undefined;
	highlights = sortHighlights([
		...highlights.filter((each) => each.id !== target.id),
		target,
	]);
	inspectedHighlightId = target.id;
	highlightFeedback = undefined;
	if (contentHash) void highlightStore().put(target);
	void announceHighlight(m.reader_highlight_restored());
	if (hadFocus) {
		await tick();
		(highlightRemoveButton ?? highlightButton ?? toggle)?.focus();
	}
}

let previous = $state.raw<Position>();
function beforeSeek() {
	countdown.cancel();
	previous = reading.engine.position;
}

function undoJump() {
	if (!previous) return;
	countdown.cancel();
	reading.engine.seek(previous);
	previous = undefined;
}

function measurePlace() {
	const engine = reading.engine;
	placeWpm = settings.wpm;
	place = remaining(
		engine.timeline,
		engine.index,
		engine.timelineWpm,
		settings.wpm,
	);
	const frame = engine.frame;
	cursorFrame = frame ? { start: frame.position, end: frame.end } : null;
}

const timeLeft = $derived.by(() => {
	// A voice sets the pace in Listen: there is no speed to work the time out from.
	if (!usesWpm || placeWpm === 0) return "";
	const seconds = Math.max(
		0,
		Math.round((place.ms * placeWpm) / settings.wpm / 1000),
	);
	return seconds >= 60
		? m.reader_time_left_minutes({ minutes: Math.round(seconds / 60) })
		: m.reader_time_left_seconds({ seconds });
});

// The Session-end panel: shown when a Session reaches the last word, with what it earned.
let finish = $state.raw<Finish>();
const sessionFinish = createSessionFinish(
	{
		showAchievements: () => profile.prefs.showAchievements,
		unlocksFor: (id) => profile.unlocksFor(id),
	},
	(next) => {
		finish = next;
	},
);

const wordCount = $derived(
	m.reader_word_count({
		word: place.word.toLocaleString(),
		words: place.words.toLocaleString(),
	}),
);

onMount(() => {
	const engine = reading.engine;
	// A URL hint can open a mode on another Clock (Listen): put the Engine on it before Play.
	const startMode = untrack(() => mode);
	if (startMode) reading.useClock(startMode.clock);
	playing = engine.playing;
	started = playing;
	focusOnPlay = loadFocusOnPlay(deviceStorage());
	// A mode view plays the Engine from its own effect, which runs these handlers inside it;
	// untrack keeps that effect from depending on the focus state it reads here.
	// Practice reads a built-in text, not one of the reader's own.
	if (!practice)
		passages = createPassageTracker({ engine, doc: untrack(() => doc) });
	checkOffered = loadCheckOffered(deviceStorage());
	aiHidden = loadAiHidden(deviceStorage());
	const stops = [
		() => clearTimeout(countTimer),
		() => clearTimeout(deleteUndoTimer),
		() => passages?.dispose(),
		engine.on("play", () =>
			untrack(() => {
				// Let every play listener (including Listen) start before sending them a pause.
				// A headset key or command must never discard a draft.
				if (checking && checkPanel?.hasAnswer()) {
					queueMicrotask(() => engine.pause());
					return;
				}
				offer = undefined;
				if (checking) void closeCheck("play");
				reminderAt = undefined;
				selectedRange = null;
				inspectedHighlightId = undefined;
				highlightFeedback = undefined;
				playing = true;
				started = true;
				tabPaused = false;
				sessionFinish.close();
				countdown.cancel();
				if (focusOnPlay) void enterFocus();
			}),
		),
		engine.on("pause", () =>
			untrack(() => {
				playing = false;
				measurePlace();
				if (!checking) refreshOffer();
				void leaveFocus();
			}),
		),
		engine.on("end", () =>
			untrack(() => {
				playing = false;
				measurePlace();
				refreshOffer();
				void leaveFocus();
			}),
		),
		// A seek while paused moves the place on screen; while playing it is not shown.
		engine.on("seek", () =>
			untrack(() => {
				reminderAt = undefined;
				inspectedHighlightId = undefined;
				highlightFeedback = undefined;
				if (!engine.playing) {
					measurePlace();
					refreshOffer();
				}
			}),
		),
	];
	let alive = true;
	stops.push(() => {
		alive = false;
	});
	if (untrack(() => canHighlight) && contentHash) {
		void highlightStore()
			.byHash(contentHash)
			.then((loaded) => {
				if (alive) highlights = loaded;
			});
	}
	const onSelectionChange = () => {
		if (running || !canHighlight) {
			selectedRange = null;
			return;
		}
		const found = readPaneSelection();
		if (found) {
			selectedRange = found;
			return;
		}
		const active = document.activeElement;
		if (
			active instanceof Element &&
			(active.closest("dialog.palette") ||
				active.closest("[data-highlight-action]"))
		) {
			return;
		}
		selectedRange = null;
	};
	document.addEventListener("selectionchange", onSelectionChange);
	stops.push(() =>
		document.removeEventListener("selectionchange", onSelectionChange),
	);
	stops.push(reading.onSessionEnd(sessionFinish.ended));
	measurePlace();
	const sound = audio();
	muted = sound.prefs.muted;
	stops.push(
		sound.subscribe(() => {
			muted = sound.prefs.muted;
		}),
	);
	// Ambient noise and the tick follow this reading; a mode on the timer Clock makes no sound.
	stops.push(
		attachReadingSound({
			engine,
			audio: sound,
			silent: () => mode?.clock === "timer",
			page: window,
		}),
	);
	toggle?.focus();
	return () => {
		for (const stop of stops) stop();
		countdown.cancel();
		clearTimeout(wakeTimer);
	};
});

// The header sits outside this component; the page stylesheet hides it, and the chrome
// here, from this mark.
$effect(() => {
	const root = document.documentElement;
	if (quiet) root.dataset.reading = "playing";
	else delete root.dataset.reading;
	return () => {
		delete root.dataset.reading;
	};
});

// The root also carries `data-playing` whenever the Engine runs, awake or quiet, so
// tooltips stay out of the way even while the chrome has woken.
$effect(() => {
	const root = document.documentElement;
	if (running) root.dataset.playing = "";
	else delete root.dataset.playing;
	return () => {
		delete root.dataset.playing;
	};
});

// The page stylesheet fits the reader to the screen from this mark.
$effect(() => {
	const root = document.documentElement;
	root.dataset.reader = "";
	return () => {
		delete root.dataset.reader;
	};
});

// The header sits outside this component; the page stylesheet hides it from this mark.
$effect(() => {
	const root = document.documentElement;
	if (focused) root.dataset.focus = "on";
	else delete root.dataset.focus;
	return () => {
		delete root.dataset.focus;
	};
});

// The tint's stylesheet draws it from marks on the root (tint/tint.css).
$effect(() => applyTint(document.documentElement, settings));

// A visual mode pauses on a hidden tab, so the reader does not lose text they never saw.
// The reader is told why when they come back, until they read on.
$effect(() => {
	if (!mode || !pausesWhenHidden(mode)) return;
	return pauseWhenHidden(reading.engine, { document }, () => {
		tabPaused = true;
	});
});

function pauseReading() {
	countdown.cancel();
	reading.engine.pause();
}

/** The settings a live preview replaced, kept until the preview is confirmed or cancelled. */
let previewBase: ReaderSettings | undefined;

function settingsDiff(
	from: ReaderSettings,
	to: ReaderSettings,
): Partial<ReaderSettings> {
	const change: Partial<ReaderSettings> = {};
	for (const key of Object.keys(to) as (keyof ReaderSettings)[]) {
		if (!Object.is(from[key], to[key])) {
			(change as Record<string, unknown>)[key] = to[key];
		}
	}
	return change;
}

/** Undo a preview without saving anything: the palette's Esc puts the reader back. */
function cancelPreview() {
	if (!previewBase) return;
	const base = previewBase;
	previewBase = undefined;
	const current = settings;
	if (current === base) return;
	settings = base;
	const revert = settingsDiff(current, base);
	if (Object.keys(revert).length > 0) {
		reading.live.change(enginePatch(revert, base));
	}
	pomodoro.follow();
}

/** Show a change on the reading surface without keeping it, for palette hover previews. */
function previewSettings(change: Partial<ReaderSettings>) {
	previewBase ??= settings;
	const next = { ...settings, ...change };
	const applied = settingsDiff(settings, next);
	if (Object.keys(applied).length === 0) return;
	settings = next;
	reading.live.change(enginePatch(applied, next));
	pomodoro.follow();
}

/**
 * A change the reader made: it applies at once and is kept on this device. The reading
 * preferences among it are kept in the Library too, which Sync sends (ticket 55).
 */
function setSettings(change: Partial<ReaderSettings>) {
	if (previewBase) cancelPreview();
	keepEdit(editVisit(visitState(), change, visitOnly), change);
}

/**
 * Apply an edit: it shows at once and is kept on this device. The reading preferences among
 * it are kept in the Library too, which Sync sends (ticket 55); the text's own speed goes to
 * the page, which keeps it with the text.
 */
function keepEdit(next: VisitEdit, change: Partial<ReaderSettings>) {
	const before = saved;
	saved = next.saved;
	settings = next.active;
	overridden = next.overridden;
	if (next.text !== text) {
		text = next.text;
		ontextspeed?.(text);
	}
	reading.live.change(enginePatch(change, settings));
	// Only what this edit changed: another tab's settings, its Usual Speed among them, stay.
	saveChangedReaderSettings(deviceStorage(), before, saved);
	pomodoro.follow();
	void Promise.resolve()
		.then(() => recordSyncedChanges(library(), next.sync))
		.catch(() => undefined);
}

/** "Reset all settings": the Usual Speed goes back too, and this text follows it. */
function resetAllSettings() {
	if (previewBase) cancelPreview();
	// Over what is stored now: a setting another tab changed since goes back too.
	saved = loadReaderSettings(deviceStorage());
	const next = resetSettings(visitState(), DEFAULT_READER_SETTINGS, visitOnly);
	keepEdit(next, settingsDiff(settings, next.active));
}

/** "Use for new texts too": the text's speed becomes the Usual Speed. Text Speeds stay. */
function useSpeedForNewTexts() {
	const next = useForNewTexts(visitState());
	const before = saved;
	saved = next.saved;
	saveChangedReaderSettings(deviceStorage(), before, saved);
	usualStatus = m.reader_usual_speed_set({ wpm: String(saved.wpm) });
	void Promise.resolve()
		.then(() => recordSyncedChanges(library(), next.sync))
		.catch(() => undefined);
}

/** Restore the reader's saved baseline and drop every Visit-only URL hint. */
function resetUrlHints() {
	const hadModeHint = modeHint !== undefined;
	const next = resetVisit(visitState());
	settings = next.active;
	overridden = next.overridden;
	modeHint = next.mode;
	if (Object.keys(next.restore).length > 0) {
		reading.live.change(enginePatch(next.restore, settings));
		pomodoro.follow();
	}
	if (hadModeHint && modeId !== savedModeId) useMode(savedModeId);
}

function closeSettings() {
	settingsOpen = false;
	settingsButton?.focus();
}

function applyPreset(preset: PresetSource) {
	const changes = presetChanges(preset);
	if (Object.keys(changes.settings).length > 0) setSettings(changes.settings);
	if (changes.sound) audio().setPrefs(changes.sound);
	if (changes.mode) selectMode(changes.mode);
}

function setWpm(wpm: number) {
	if (!usesWpm) return;
	const next = clampWpm(wpm);
	if (next !== settings.wpm) setSettings({ wpm: next });
}

/** Show a Reading Mode without saving it, for a reset that leaves the stored mode alone. */
function useMode(id: ModeId) {
	if (id === modeId) return;
	const next = readerModes.get(id);
	if (!next) return;
	// Never auto-start audio when switching into Listen; let the reader press Play.
	autoplay = id === "listen" ? false : reading.engine.playing;
	countdown.cancel();
	// Each Clock keeps its own time, so the Engine stops before it changes Clock and the next
	// mode plays on from the same Position.
	reading.engine.pause();
	reading.useClock(next.clock);
	modeId = id;
}

function selectMode(id: ModeId) {
	if (!readerModes.get(id)) return;
	modeHint = undefined;
	savedModeId = id;
	saveReaderMode(deviceStorage(), id);
	useMode(id);
}

// The Voice button: RSVP to Listen's One-word view, and back. Pacer and Ticker have neither.
const voice = $derived(voiceSwitch(modes, modeId));
const voiceLines = $derived.by(() => {
	const label =
		voice?.to === "listen" ? m.reader_voice() : m.reader_back_to_rsvp();
	const at = label.lastIndexOf(" ");
	return at < 0 ? [label] : [label.slice(0, at), label.slice(at + 1)];
});

/**
 * One press each way, at the same place, and paused: no voice speaks and no word flashes
 * until the reader presses Play. It is the reader choosing the mode, so it is kept and a
 * link's mode hint goes. The place does not move, so a long pause still goes back to its
 * sentence at the next Play.
 */
function switchVoice() {
	const to = voiceSwitch(modes, modeId)?.to;
	if (!to) return;
	pauseReading();
	if (to === "listen") {
		// Listen opens on the view handed to it, and it is kept for later. A voice that reports
		// only sentences shows the full text with its note, and the choice stays.
		listenView.asked = "word";
		const storage = deviceStorage();
		saveListenPrefs(storage, withView(loadListenPrefs(storage), "word"));
	}
	selectMode(to);
}

/**
 * Turning a narrow phone moves the Voice button between the bottom row and the top bar: two
 * copies, one shown. The keyboard follows it to the copy that shows. Same query as the CSS.
 */
let voiceHidFocus = false;
function voiceBlurred(event: FocusEvent) {
	const button = event.currentTarget as HTMLElement;
	voiceHidFocus = event.relatedTarget === null && !button.checkVisibility();
}
$effect(() => {
	const sideways = window.matchMedia(
		"(640px <= width < 830px) and (max-height: 480px)",
	);
	const follow = () =>
		requestAnimationFrame(() => {
			const active = document.activeElement;
			const lost =
				voiceHidFocus ||
				(active instanceof HTMLElement &&
					active.classList.contains("voice") &&
					!active.checkVisibility());
			voiceHidFocus = false;
			if (!lost) return;
			for (const button of document.querySelectorAll<HTMLElement>(
				"button.voice",
			)) {
				if (button.checkVisibility()) button.focus();
			}
		});
	sideways.addEventListener("change", follow);
	return () => sideways.removeEventListener("change", follow);
});

function jumpToChapter(index: number) {
	const chapter = chapters[index];
	if (!chapter) return;
	beforeSeek();
	reading.engine.seek(chapter.position);
}

function jumpToPercent(percent: number) {
	const seek = progressSeeker(doc);
	beforeSeek();
	reading.engine.seek(seek(percent / 100));
}

const bridgeToken = Symbol("reader-palette-bridge");
$effect(() => {
	readerBridge.set(bridgeToken, {
		pause: pauseReading,
		settings,
		modeId,
		modes,
		chapters,
		usesWpm,
		paused: !running,
		canHighlight,
		hasSelection: selectedRange !== null,
		applyPreset,
		setSettings,
		previewSettings,
		cancelPreview,
		setWpm,
		selectMode,
		switchVoice,
		highlightSentence: highlightCurrentSentence,
		highlightSelection: () => void highlightCurrentSelection(),
		jumpToChapter,
		jumpToPercent,
	});
});
onDestroy(() => readerBridge.clear(bridgeToken));

/**
 * Start reading, however it was asked for: after a pause of 30 seconds or more the Cursor
 * first goes back to its sentence, once, so the countdown shows where reading starts.
 */
function startPlaying() {
	const engine = reading.engine;
	if (engine.playing || countdown.running) return;
	// A draft in Check yourself, or a Pomodoro break, holds the reader: a headset or lock-screen
	// Play does nothing, so the pause still counts from when reading stopped.
	// The play listeners still pause any other start at once.
	if (onBreak || (checking && checkPanel?.hasAnswer())) return;
	reminderAt = undefined;
	reading.pauses.beforePlay({
		enabled: settings.backToSentence,
		training: practice !== undefined,
	});
	if (settings.countdown && usesCountdown) {
		// With focus on Play the chrome goes now, not when the words start: the stage must
		// not move between the count and the first word.
		if (focusOnPlay) void enterFocus();
		countdown.start();
	} else engine.play();
}

function togglePlay() {
	const engine = reading.engine;
	if (engine.playing) engine.pause();
	else if (countdown.running) countdown.cancel();
	else startPlaying();
}

/** End the break. Reading stays paused, with the keyboard on Play. */
async function endBreak() {
	pomodoro.endBreak();
	await tick();
	toggle?.focus();
}

/** The reader is done with the break: back to the controls, and on with the text. */
async function resumeReading() {
	await endBreak();
	togglePlay();
}

/** Rewind. There is nowhere to go back to without chapters, so that rewind does nothing. */
function rewind(unit: BackUnit) {
	if (unit === "chapter" && chapters.length === 0) return;
	reading.engine.back(unit);
}

/** Skip forward. Without chapters, chapter skip does nothing. */
function skip(unit: BackUnit) {
	if (unit === "chapter" && chapters.length === 0) return;
	reading.engine.skip(unit);
}

/** Rewind by the reader's own number of words. */
function rewindWords() {
	reading.engine.backWords(settings.rewindStep);
}

function run(command: ReaderCommand) {
	switch (command.kind) {
		case "toggle":
			togglePlay();
			break;
		case "back":
			rewind(command.unit);
			break;
		case "skip":
			skip(command.unit);
			break;
		case "back-words":
			rewindWords();
			break;
		case "speed":
			setWpm(settings.wpm + command.delta);
			break;
		case "mode":
			selectMode(
				nextMode(
					modes.map((entry) => entry.id),
					modeId,
					command.step,
				),
			);
			break;
		case "focus":
			toggleFocus();
			break;
		case "highlight":
			if (!running) void triggerHighlight();
			break;
		case "mute":
			toggleMute();
			break;
		case "help":
			helpOpen = !helpOpen;
			break;
	}
}

function onKeydown(event: KeyboardEvent) {
	wake();
	// A break takes the screen: the reader's keys wait behind it.
	if (event.defaultPrevented || onBreak) return;
	if (settingsOpen && event.target instanceof Element) {
		if (
			event.key.startsWith("Arrow") &&
			event.target.closest("#reader-settings")
		)
			return;
		if (
			event.key === "Escape" &&
			document.querySelector("#theme-picker:popover-open")
		)
			return;
	}
	// Check yourself and Catch me up take the whole reader: their own keys, and no shortcut of the reader's.
	if (checking || reminderOpen) {
		if (event.key === "Escape") {
			event.preventDefault();
			// What opened over the panel closes first, so a draft outlives it.
			if (settingsOpen) closeSettings();
			else if (helpOpen) helpOpen = false;
			else if (checking) void closeCheck();
			else void closeReminder();
		}
		return;
	}
	if (event.key === "Escape" && focused) {
		event.preventDefault();
		void leaveFocus();
		return;
	}
	if (event.key === "Escape" && settingsOpen) {
		event.preventDefault();
		closeSettings();
		return;
	}
	if (event.key === "Escape" && helpOpen) {
		helpOpen = false;
		return;
	}
	const target = event.target instanceof HTMLElement ? event.target : undefined;
	const command = commandForKey({
		key: event.key,
		shiftKey: event.shiftKey,
		ctrlKey: event.ctrlKey,
		metaKey: event.metaKey,
		altKey: event.altKey,
		target: target && {
			tagName: target.tagName,
			role: target.getAttribute("role"),
			isContentEditable: target.isContentEditable,
		},
	});
	if (!command) return;
	event.preventDefault();
	run(command);
}

function onPointerDown() {
	wake();
	tapLeftFocus = focused;
	void leaveFocus("pointer");
}

/** What a press on these does is their own business, not the reading area's. */
const OWN_PRESS =
	"button, a, input, select, textarea, label, summary, [role='slider'], [data-chrome], [data-session-end]";

/** Where a tap at `at` goes: the word, or the start of its sentence. */
function seekTarget(at: Position, unit: string | null): Position {
	if (unit !== "sentence") return at;
	const frames = reading.engine.timeline.frames;
	const index = frameAtPosition(frames, at);
	return frames[sentenceBounds(frames, index).from]?.position ?? at;
}

/**
 * A tap on the reading area plays or pauses. On the paused text, a tap on a word goes there
 * instead (in RSVP, to the start of its sentence) and stays paused, so the reader can find
 * their place before reading on.
 */
function onReadingTap(event: MouseEvent) {
	if (tapLeftFocus) {
		tapLeftFocus = false;
		return;
	}
	if (onBreak || !(event.target instanceof Element)) return;
	if (event.target.closest(OWN_PRESS)) return;
	// Selecting words is not a tap.
	if (!window.getSelection()?.isCollapsed) return;
	const text = event.target.closest("[data-seekable]");
	if (text && !reading.engine.playing) {
		const mark = event.target.closest<HTMLElement>("mark[data-highlight]");
		const at = positionAt(document, text, event.clientX, event.clientY);
		if (at)
			reading.engine.seek(seekTarget(at, text.getAttribute("data-seekable")));
		if (mark?.dataset.highlight) {
			inspectedHighlightId = mark.dataset.highlight;
			highlightFeedback = undefined;
		}
		return;
	}
	togglePlay();
}

// What a paused RSVP shows. The focus state is the word alone, and so is the time the
// settings are open, so a change to how the word looks can be seen as it is made.
const pauseView = $derived(
	focused || settingsOpen ? "focus" : settings.pauseView,
);

/**
 * A paste on the reader opens its text in place of this one. A field and a dialog take their
 * own paste, and Check yourself and a Lesson's practice keep their text.
 */
function onPaste(event: ClipboardEvent) {
	if (!onpastetext || practice || checking || reminderOpen) return;
	const text = pastedText(event);
	if (text === null) return;
	event.preventDefault();
	if (text.trim() !== "") onpastetext(text);
}
</script>

<svelte:window onkeydown={onKeydown} onpointerdown={onPointerDown} onpaste={onPaste} />

<h1 class="sr-only" data-testid="reader-source" data-source={source}>
	{title ?? m.reader_reading()}
</h1>

<p role="status" class="sr-only">{focused ? m.reader_focus_status() : ""}</p>
<p role="status" class="sr-only">{muteStatus}</p>
<p role="status" class="sr-only">{usualStatus}</p>
<p role="status" class="sr-only" data-testid="highlight-status">{highlightStatus}</p>
{#if focused}
	<span class="focus-start" tabindex="-1" bind:this={focusStart}></span>
	<!-- Hidden until a keyboard reaches it: the one control left in focus. -->
	<button type="button" class="leave segment border-2 border-ink" data-focus-leave onclick={() => leaveFocus()}
		>{m.reader_focus_leave()}</button
	>
{/if}

<div class="bar px-gutter" data-chrome data-testid="reader-bar">
	<button type="button" class="segment border-2 border-ink new"
		aria-label={practice ? m.lesson_back() : undefined} onclick={onNewText}>
		<Icon name="back" size={18} />
		{practice ? m.lesson_back_short() : m.reader_new_text()}
	</button>
	{@render voiceButton("bar")}
	<div class="tools">
		{#if canHighlight}
			<button
				type="button"
				class="tool tooltip-trigger highlight-tool"
				data-testid="highlight-button"
				data-highlight-action
				data-held={running ? "" : undefined}
				aria-label={selectedRange
					? m.reader_highlight_selection()
					: m.reader_highlight_sentence()}
				aria-pressed={activeHighlight !== undefined}
				aria-keyshortcuts="H"
				bind:this={highlightButton}
				onmousedown={(event) => {
					if (selectedRange) event.preventDefault();
				}}
				onclick={() => void triggerHighlight()}
				><Icon name="highlight" /><Tooltip
					text={selectedRange
						? m.reader_highlight_selection()
						: m.reader_highlight_sentence()}
					side="bottom"
				/></button
			>
		{/if}
		<button
			type="button"
			class="tool tooltip-trigger mute"
			aria-label={m.reader_mute()}
			aria-pressed={muted}
			aria-keyshortcuts="Shift+S"
			data-sound="none"
			onclick={toggleMute}
			><Icon name={muted ? "muted" : "sound"} /><Tooltip text={m.reader_mute()} side="bottom" /></button
		>
		<button
			type="button"
			class="tool tooltip-trigger"
			aria-label={m.reader_focus()}
			aria-keyshortcuts="F"
			onclick={enterFocus}
			><Icon name="focus" /><Tooltip text={m.reader_focus()} side="bottom" /></button
		>
		<div class="keys"><Shortcuts bind:open={helpOpen} /></div>
		<button
			type="button"
			class="tool tooltip-trigger"
			aria-label={m.reader_settings_open()}
			aria-expanded={settingsOpen}
			aria-controls="reader-settings"
			bind:this={settingsButton}
			onclick={() => (settingsOpen ? closeSettings() : (settingsOpen = true))}
			><Icon name="settings" /><Tooltip
				text={m.reader_settings_open()}
				side="bottom"
				align="end"
			/></button
		>
	</div>
	{#if practice}
		<div class="practice basis-full" data-held={running ? "" : undefined}>
			<PracticeStrip {practice} wpm={usesWpm ? settings.wpm : undefined} />
		</div>
	{/if}
	{#if source === "share"}
		<!-- Anyone can craft a Share Link, so its text is marked as not ours. -->
		<p class="caption shared text-ink-2" data-testid="shared-notice">{m.reader_shared_notice()}</p>
	{/if}
	{#if moved}
		<p class="caption shared moved text-ink-2" data-testid="sync-moved">
			<span role="status">{m.sync_moved()}</span>
			<span aria-hidden="true">·</span>
			<button type="button" class="segment" onclick={moved.onback}>{m.sync_moved_back()}</button>
		</p>
	{/if}
	<!-- The page says these to screen readers: this reader is made anew for each text. A failed
	     paste's message stands in for the Undo offer until it is dismissed, so a small phone
	     never stacks the two. The dot after the message wraps with it, never alone. -->
	{#if pasteError}
		<p class="caption shared moved text-ink-2" data-testid="paste-error">
			<span>{pasteError.message}<span class="paste-dot" aria-hidden="true">·</span></span>
			<button type="button" class="segment" onclick={pasteError.ondismiss}>{m.reader_paste_dismiss()}</button>
		</p>
	{:else if pasted}
		<p class="caption shared moved text-ink-2" data-testid="paste-notice">
			<span>{m.reader_pasted()}<span class="paste-dot" aria-hidden="true">·</span></span>
			<span class="paste-actions">
				<button type="button" class="segment" onclick={pasted.onundo}>{m.reader_pasted_undo()}</button>
				<span aria-hidden="true">·</span>
				<button type="button" class="segment" onclick={pasted.ondismiss}>{m.reader_paste_dismiss()}</button>
			</span>
		</p>
	{/if}
	{#if canHighlight && !running}
		{#if deletedHighlight}
			<p class="caption shared moved text-ink-2" data-testid="highlight-undo-notice">
				<span>{m.reader_highlight_deleted()}<span class="paste-dot" aria-hidden="true">·</span></span>
				<button
					type="button"
					class="segment"
					data-testid="highlight-undo"
					bind:this={highlightUndoButton}
					onclick={() => void undoDeleteHighlight()}>{m.reader_highlight_undo()}</button
				>
			</p>
		{:else if selectedRange}
			<p class="caption shared moved text-ink-2" data-testid="highlight-selection-notice">
				<span>{m.reader_highlight_selection_ready()}<span class="paste-dot" aria-hidden="true">·</span></span>
				<button
					type="button"
					class="segment"
					data-testid="highlight-selection"
					data-highlight-action
					onmousedown={(event) => event.preventDefault()}
					onclick={() => void highlightCurrentSelection()}>{m.reader_highlight_selection()}</button
				>
			</p>
		{:else if activeHighlight}
			<p class="caption shared moved text-ink-2" data-testid="highlight-notice">
				<span
					>{highlightFeedback === "joined"
						? m.reader_highlight_joined()
						: highlightFeedback === "added"
							? m.reader_highlight_added()
							: m.reader_highlight_exists()}<span class="paste-dot" aria-hidden="true"
						>·</span
					></span
				>
				<button
					type="button"
					class="segment"
					data-testid="highlight-remove"
					bind:this={highlightRemoveButton}
					onclick={() => void removeHighlight(activeHighlight)}>{m.reader_highlight_remove()}</button
				>
			</p>
		{/if}
	{/if}
	{#if urlHintsActive && !practice}
		<p class="caption hints text-ink-2" data-testid="url-hints-cue">
			<span role="status">{m.reader_link_hints({ hints: hintSummary })}</span>
			<span aria-hidden="true">·</span>
			<button
				type="button"
				class="segment"
				data-testid="reset-url-hints"
				onclick={resetUrlHints}>{m.reader_reset_to_yours()}</button
			>
		</p>
	{/if}
</div>

{#if settings.showProgress}
	<div class="seek" data-chrome>
		<SeekBar {beforeSeek} engine={reading.engine} {doc} {chapters} />
	</div>
{/if}

<div class="strip px-gutter" data-chrome data-testid="reader-strip">
	<div bind:this={modeSwitch} role="group" aria-label={m.reader_mode_label()} class="segment-group modes">
		{#each modes as entry (entry.id)}
			<button
				type="button"
				class="segment"
				aria-pressed={entry.id === modeId}
				onclick={() => selectMode(entry.id)}>{modeName(entry.id)}</button
			>
		{/each}
	</div>
	{#if chapters.length > 0}
		<ChapterList {beforeSeek} engine={reading.engine} {chapters} />
	{/if}
</div>

{#if settings.showKeytips}
	<!-- Paused only, on wide screens: the keys stay out of the way while the words play. -->
	<p
		class="keytips caption text-ink-2"
		data-chrome
		data-testid="reader-keytips"
		data-held={running || checking || reminderOpen ? "" : undefined}
	>
		{m.reader_keytips()}
	</p>
{/if}

{#if tabPaused}
	<p
		class="tab-cue caption text-ink-2"
		role="status"
		data-chrome
		data-testid="tab-pause-cue"
	>
		{m.reader_tab_paused()}
	</p>
{/if}

{#if timer?.phase === "focus" && settings.pomodoroShowTimer}
	<PomodoroTimer remainingMs={timer.remainingMs} />
{/if}

<!-- The reading area and the playback controls: the room Check yourself fills. -->
<div class="stage" data-stage>
<!-- Space and K play and pause from the keyboard; this is the same for a tap. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="reading" data-reading-area inert={checking !== undefined || reminderOpen} onclick={onReadingTap}>
	{#if mode}
		{#await mode.view() then view}
			<view.default
				engine={reading.engine}
				{doc}
				{highlights}
				{autoplay}
				{language}
				{title}
				{pauseView}
				aids={settings}
				{count}
				play={startPlaying}
				clock={reading.clocks[mode.clock] ?? reading.useClock(mode.clock)}
			/>
			{#if firstSession && modeId === "rsvp" && !practice && !running && !checking && !finish}
				<p class="first-cue caption text-ink-2" data-chrome>
					{settings.orpMark ? m.reader_first_cue() : m.reader_first_cue_unmarked()}
				</p>
			{/if}
		{/await}
	{/if}
	{#if finish}
		<SessionEnd
			record={finish.record}
			unlocks={finish.unlocks}
			onclose={() => {
				sessionFinish.close();
				toggle?.focus();
			}}
			check={offer?.kind === "finish" ? checkButtonView : undefined}
		/>
	{/if}
</div>

<section class="controls px-gutter" class:lesson={practice !== undefined} data-testid="controls" data-chrome inert={checking !== undefined || reminderOpen}>
	<div class="speed">
		{#if usesWpm}
			<WpmSlider wpm={settings.wpm} onchange={setWpm} />
			{#if offersUsual}
				{@render usualButton("speed")}
			{/if}
		{/if}
	</div>
	<div class="transport" class:chapterless={chapters.length === 0}>
		<button
			type="button"
			class="play"
			bind:this={toggle}
			onclick={togglePlay}
		>
			<Icon name={playing || count !== null ? "pause" : "play"} size={26} />
			<span class="sr-only"
				>{playing ? m.reader_pause() : count !== null ? m.reader_countdown_cancel() : m.reader_play()}</span
			>
		</button>
		<div role="group" aria-label={m.reader_rewind_label()} class="rewinds">
			<button
				type="button"
				class="segment border-2 border-ink"
				aria-label={backWordsName(settings.rewindStep)}
				aria-keyshortcuts={WORD_REWIND.keyshortcuts}
				onclick={rewindWords}
			>
				<span aria-hidden="true">←</span>
				{rewindWordsName(settings.rewindStep)}
			</button>
			{#each REWINDS as entry (entry.unit)}
				{#if entry.unit === "sentence"}
					<button
						type="button"
						class="segment border-2 border-ink"
						aria-label={shortcutName(entry.shortcut)}
						aria-keyshortcuts={entry.keyshortcuts}
						onclick={() => rewind(entry.unit)}
					>
						<span aria-hidden="true">←</span>
						{rewindName(entry.unit)}
					</button>
				{:else}
					<button
						type="button"
						class="segment border-2 border-ink icon-skip tooltip-trigger"
						data-unit={entry.unit}
						aria-label={shortcutName(entry.shortcut)}
						aria-keyshortcuts={entry.keyshortcuts}
						disabled={entry.unit === "chapter" && chapters.length === 0}
						onclick={() => rewind(entry.unit)}
					>
						<Icon
							name={entry.unit === "paragraph" ? "paragraph_back" : "chapter_back"}
							size={20}
						/>
						{#if entry.unit === "paragraph"}
							<span class="words"><span aria-hidden="true">←</span> {rewindName(entry.unit)}</span>
						{/if}
						<Tooltip text={shortcutName(entry.shortcut)} side="top" align="end" />
					</button>
				{/if}
			{/each}
		</div>
		<div role="group" aria-label={m.reader_skip_label()} class="skips">
			{#each SKIPS as entry (entry.unit)}
				<button
					type="button"
					class="segment border-2 border-ink icon-skip tooltip-trigger"
					data-unit={entry.unit}
					aria-label={shortcutName(entry.shortcut)}
					aria-keyshortcuts={entry.keyshortcuts}
					disabled={entry.unit === "chapter" && chapters.length === 0}
					onclick={() => skip(entry.unit)}
				>
					<Icon
						name={entry.unit === "paragraph" ? "paragraph_forward" : "chapter_forward"}
						size={20}
					/>
					{#if entry.unit === "paragraph"}
						<span class="words">{rewindName(entry.unit)} <span aria-hidden="true">→</span></span>
					{/if}
					<Tooltip text={shortcutName(entry.shortcut)} side="top" align="end" />
				</button>
			{/each}
		</div>
	</div>
	<!-- Paused only, in place: the bar keeps its size while the words play. -->
	<div class="place" data-held={running ? "" : undefined}>
		{#if timeLeft}
			<span data-testid="time-left">{timeLeft}</span>
		{/if}
		<!-- On a phone the count shows only where there is no time left to show. -->
		<span class:second={timeLeft} data-testid="word-count">{wordCount}</span>
	</div>
	<div class="zones" data-held={running ? "" : undefined}>
		{#if usesWpm}
			<SpeedZones wpm={settings.wpm} onpick={setWpm} compact />
			{#if offersUsual}
				{@render usualButton("zones")}
			{/if}
		{/if}
	</div>
	<!-- The bottom row: the Voice button at its start, in the same spot in RSVP and Listen,
	     and on while the words play. One button that changes its words, so keyboard focus
	     stays on it. Go to and its undo sit here, not in the strip: four modes already fill a
	     320 px strip, and a second strip row takes the room Listen's settings need. -->
	<div class="foot">
	{@render voiceButton("foot")}
	<div class="more" data-held={running ? "" : undefined}>
		<!-- Before Go to, so that showing it moves nothing: the row is packed to the end, and
		     while there is nothing to offer an unseen copy holds its width, so the row wraps
		     the same way (with Undo jump beside it, say) whether the button is there or not. -->
		{#if reminderLanguage && contentHash && !running}
			<button type="button" class="text-button check-open" data-testid="catch-up-open"
				bind:this={reminderButton} onclick={openReminder}>{m.catch_up_beta()}</button>
		{:else if checkOffered && !practice}
			{#if offer && !(offer.kind === "finish" && finish)}
				{@render checkButtonView()}
			{:else}
				<span class="text-button check-open" aria-hidden="true" data-held>{m.check_open()}</span>
			{/if}
		{/if}
		<GoTo engine={reading.engine} {doc} {beforeSeek} words={place.words} />
		{#if previous}
			<button type="button" class="segment" onclick={undoJump}>{m.reader_undo_jump()}</button>
		{/if}
		{#if failed}
			<p role="status" class="caption text-red-ink">{m.reader_rebuild_failed()}</p>
		{/if}
		<div class="feedback"><FeedbackButton onopen={pauseReading} icon /></div>
	</div>
	</div>
</section>

{#if reminderOpen && reminderAt && reminderLanguage && contentHash}
	<CatchUpPanel {doc} {chapters} {contentHash} language={reminderLanguage} at={reminderAt} onclose={closeReminder} onplay={playFromReminder}/>
{:else if checking}
	<CheckPanel
		bind:this={checkPanel}
		passage={checking.passage}
		{doc}
		{contentHash}
		wpm={settings.wpm}
		{usesWpm}
		onwpm={setWpm}
		{frequencies}
		finished={checking.kind === "finish"}
		{language}
		{aiHidden}
		onfinish={finishCheck}
		onclose={() => closeCheck()}
		oncontinue={keepReading}
		onagain={readAgain}
		onjump={jumpToSentence}
		onstop={() => setCheckOffered(false)}
	/>
{/if}
</div>

{#if timer && onBreak}
	<PomodoroBreak
		{timer}
		rounds={settings.pomodoroRounds}
		onresume={resumeReading}
		onextend={() => pomodoro.extendBreak()}
		onclose={endBreak}
	/>
{/if}

<!-- Beside the speed, or beside the Speed Zones where the settings sidebar leaves the bar
     narrow: either way it takes no row of its own. -->
{#snippet usualButton(at: "speed" | "zones")}
	<button
		type="button"
		class="text-button usual-speed at-{at}"
		data-testid="use-for-new-texts"
		onclick={async (event) => {
			// The button goes once the speeds agree: keyboard focus moves to the speed itself.
			const bar = event.currentTarget.closest("section");
			useSpeedForNewTexts();
			await tick();
			bar?.querySelector<HTMLElement>("[role='slider']")?.focus();
		}}>{m.reader_use_for_new_texts()}</button
	>
{/snippet}

<!-- The Voice button: at the start of the bottom row, or in the top bar on a narrow phone
     held sideways, where that row has no room. Only one shows. -->
{#snippet voiceButton(at: "foot" | "bar")}
	{#if voice}
		<button
			type="button"
			class="segment border-2 border-ink voice at-{at}"
			data-testid="voice-switch"
			onclick={switchVoice}
			onblur={voiceBlurred}
		>
			<Icon name={voice.to === "listen" ? "voice" : "rsvp"} size={20} />
			<!-- Two lines at most where the row is short: the break is before the last word. -->
			<span
				>{#each voiceLines as line, i (i)}{#if i > 0}{" "}{/if}<span class="line"
						>{line}</span
					>{/each}</span
			>
		</button>
	{/if}
{/snippet}

{#snippet checkButtonView()}
	<button
		type="button"
		class="text-button check-open"
		data-testid="check-open"
		bind:this={checkButton}
		onclick={openCheck}>{m.check_open()}</button
	>
{/snippet}

<div id="reader-settings">
	<SettingsPanel
		bind:open={() => settingsOpen, (open) => (open ? (settingsOpen = true) : closeSettings())}
		{settings}
		onchange={setSettings}
		used={mode ? settingsShown(mode, listenView.current) : []}
		{modes}
		{modeSwitch}
		{muted}
		ontogglemute={toggleMute}
		{modeId}
		onmode={selectMode}
		onwpm={setWpm}
		silent={mode?.clock === "timer"}
		{focusOnPlay}
		onfocusonplay={setFocusOnPlay}
		{checkOffered}
		oncheckoffered={setCheckOffered}
		{aiHidden}
		onaihidden={setAiHidden}
		snapshot={() => ({
			// The text's own speed, never a Share Link's for this visit.
			settings: { ...saved, wpm: speedInUse({ text, usual: saved.wpm }) },
			sound: audio().prefs,
			// The mode on screen, unless a URL hint put it there for this Visit only.
			mode: modeHint === undefined ? modeId : savedModeId,
		})}
		onapply={applyPreset}
		onreset={resetAllSettings}
		onfeedback={pauseReading}
		{offersUsual}
		onusual={useSpeedForNewTexts}
	/>
</div>

<style>
	/* The top bar: a way out to a new text, then the tools. */
	.bar {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-1) var(--spacing-s-2);
		/* Room under the tools: the seek bar's thin line needs 24px clear around its middle. */
		padding-block: var(--spacing-s-1) 12px;
	}

	.new {
		display: inline-flex;
		align-items: center;
		gap: var(--spacing-s-1);
	}

	.tools {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--spacing-s-1);
	}

	/* Phones keep the tools on the same row as New text: edge to edge, and on the narrowest
	   the way out is its words alone. */
	@media (max-width: 399px) {
		.tools {
			gap: 0;
		}
	}

	@media (max-width: 359px) {
		.bar {
			column-gap: var(--spacing-s-1);
		}

		.new {
			padding-inline: var(--spacing-s-1);
		}

		.new :global(.icon) {
			display: none;
		}
	}

	.shared {
		flex-basis: 100%;
		margin: 0;
	}

	.moved,
	.hints {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 0.5rem;
	}

	.hints {
		flex-basis: 100%;
		margin: 0;
	}

	.paste-dot {
		margin-inline-start: 0.5rem;
	}

	.paste-actions {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		white-space: nowrap;
	}

	/* A square button with one of Speeedy's icons, named for the screen reader. */
	.tool,
	.tools :global(.tool) {
		display: inline-grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: var(--radius-control);
		color: var(--color-ink-2);
		cursor: pointer;
		transition: background-color var(--motion-quick) var(--motion-ease);
	}

	.tool:hover,
	.tools :global(.tool:hover) {
		background: var(--color-paper-2);
		color: var(--color-ink);
	}

	.tool[aria-expanded="true"],
	.tools :global(.tool[aria-expanded="true"]) {
		background: var(--color-pressed);
		color: var(--color-on-pressed);
	}

	.highlight-tool[aria-pressed="true"] {
		background: var(--color-highlight);
		color: var(--color-ink);
	}

	/* The seek bar runs edge to edge. */
	.seek {
		width: 100%;
	}

	/* The strip: the Reading Mode and Chapters, centred over the text. */
	.strip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: var(--spacing-s-1) var(--spacing-s-2);
		padding-block: var(--spacing-s-1);
	}

	/* Desktop only, paused only: a quiet line of the keys, holding its place so the text does
	   not move when the words start. It fades out with the rest of the chrome while playing. */
	.keytips {
		display: none;
		margin: 0;
		padding-block: 0 var(--spacing-s-1);
		text-align: center;
	}

	.keytips[data-held] {
		opacity: 0;
		visibility: hidden;
		transition:
			opacity var(--motion-quick) var(--motion-ease),
			visibility 0s linear var(--motion-quick);
	}

	@container reader (min-width: 861px) {
		.keytips {
			display: block;
		}
	}

	.first-cue {
		display: none;
		position: absolute;
		inset: 0 0 auto;
		margin: 0;
		text-align: center;
		pointer-events: none;
	}

	/* A phone held sideways has no room above the word, and nothing may cross it. */
	@media (width < 861px) and (min-height: 481px) {
		.first-cue {
			display: block;
		}
	}

	/* The tab-switch cue: flat text, no blur or shadow, cleared the moment reading resumes. */
	.tab-cue {
		margin: 0;
		padding-block: 0 var(--spacing-s-1);
		text-align: center;
	}

	.strip > :global(.list) {
		flex-basis: 100%;
	}

	/* Four modes do not fit the narrowest phones at the usual padding. */
	@media (max-width: 359px) {
		.modes > button {
			padding-inline: var(--spacing-s-1);
		}
	}

	/* The bottom bar. On a phone: the transport, then the speed beside the place in the text,
	   then the Speed Zones. With a tablet's room or more, the transport sits between the speed
	   and the place. The room is the reader's, less the settings sidebar when it is open. It
	   is the same size playing or paused, so it never moves. */
	.controls {
		flex-shrink: 0;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		grid-template-areas:
			"transport transport"
			"speed place"
			"zones zones"
			"more more";
		align-items: center;
		gap: var(--spacing-s-1) var(--spacing-s-2);
		padding-block: var(--spacing-s-2) max(var(--spacing-s-2), env(safe-area-inset-bottom));
	}

	/* Leave room for the word on short phones, even with the extra Lesson row. */
	@media (max-height: 640px) {
		.bar:has(.practice) {
			padding-block: 0 10px;
			row-gap: 4px;
		}

		.bar:has(.practice) ~ .strip {
			padding-block: 4px;
		}

		.bar:has(.practice) ~ .stage > .controls {
			padding-block: 4px max(4px, env(safe-area-inset-bottom));
			row-gap: 4px;
		}
	}

	@container reader (width < 861px) {
		/* Give each button its own 44px row. Take the extra height from gaps
		   and padding so the word and Listen text keep their room. */
		.controls {
			padding-block: 8px max(8px, env(safe-area-inset-bottom));
		}

		.speed:empty,
		.zones:empty {
			display: none;
		}

		/* No Speed Zones (Listen): drop their row, so its gap does not take room from the
		   text above on a small phone. */
		.controls:has(> .zones:empty) {
			row-gap: 4px;
			padding-top: 4px;
			grid-template-areas:
				"transport transport"
				"speed place"
				"more more";
		}
	}

	@media (width < 861px) and (max-height: 640px), (width < 1000px) and (max-height: 480px) {
		.bar {
			padding-block: 0 10px;
		}

		.strip {
			padding-block: 4px 0;
			row-gap: 4px;
		}

		.controls {
			padding-block: 4px max(4px, env(safe-area-inset-bottom));
			row-gap: 4px;
		}
	}

	@container reader (min-width: 861px) {
		.controls {
			grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
			grid-template-areas:
				"speed transport place"
				"zones transport more";
			column-gap: var(--spacing-s-4);
		}
	}

	/* A sideways phone has room for the transport between the speed and the place,
	   but not for a separate row for each. Keep both rows even in Listen. The largest
	   phones are wider than 861px on their side, so this reaches past it. */
	@media (640px <= width < 1000px) and (max-height: 480px) {
		.keytips {
			display: none;
		}

		/* "Use for new texts too" goes beside the speed, where the bar is one row. */
		.speed > .usual-speed.at-speed {
			display: inline-flex;
		}

		.zones > .usual-speed.at-zones {
			display: none;
		}

		.strip {
			column-gap: var(--spacing-s-1);
		}

		.modes > button,
		.rewinds > button:not(.icon-skip) {
			padding-inline: var(--spacing-s-1);
		}

		.strip > :global(.current) {
			flex: 1;
			max-width: fit-content;
		}

		.controls,
		.controls:has(> .zones:empty) {
			grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
			grid-template-areas:
				"speed transport place"
				"zones transport more";
			column-gap: var(--spacing-s-1);
			padding-inline: var(--spacing-s-1);
		}

		.controls .foot,
		.controls .more {
			flex-wrap: nowrap;
			gap: 4px;
		}

		/* Listen's place is one short line, so this row can be taller there: keep the row on
		   the bar's bottom edge, where it is in RSVP. */
		.foot {
			align-self: end;
		}

		.controls .voice {
			padding-inline: var(--spacing-s-1);
		}

		.more .check-open {
			/* This label can wrap. Both neighbouring icons keep their 44px. */
			flex: 1;
			justify-content: center;
			line-height: 1.2;
			text-align: center;
		}

		/* Undo shares the row above with the word count. */
		.more > .segment {
			position: absolute;
			bottom: calc(100% + 4px);
			left: 0;
			max-width: 44%;
			line-height: 1.2;
			padding: 0;
		}
	}

	.speed {
		grid-area: speed;
		min-width: 0;
	}

	.zones {
		grid-area: zones;
		min-width: 0;
		/* "Use for new texts too" sits beside the Speed Zones, so the bar keeps its height. */
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		column-gap: var(--spacing-s-2);
	}

	.speed {
		container: speed / inline-size;
		display: flex;
		align-items: center;
		column-gap: var(--spacing-s-1);
	}

	/* The speed keeps its width: only the button beside it gives way. */
	.speed > :global(:not(.usual-speed)) {
		flex-shrink: 0;
	}

	/* On a narrow screen the label takes two short lines rather than a row of its own. */
	.usual-speed {
		line-height: 1.2;
		text-align: start;
	}

	.usual-speed.at-zones {
		flex: 1 1 6em;
		max-width: max-content;
	}

	/* As tall as the speed it sits beside, so the row keeps its height. */
	.usual-speed.at-speed {
		display: none;
		flex: 0 1 auto;
		align-self: stretch;
		min-width: 0;
		min-height: 0;
	}

	@container reader (width < 400px) {
		.zones {
			column-gap: var(--spacing-s-1);
		}
	}

	@container reader (min-width: 861px) {
		.usual-speed.at-speed {
			display: inline-flex;
		}

		.usual-speed.at-zones {
			display: none;
		}
	}

	/* No room beside the speed on the smallest phones: the settings panel offers it. */
	@container speed (width < 255px) {
		.speed > .usual-speed.at-speed {
			display: none;
		}
	}

	.place {
		grid-area: place;
		display: grid;
		justify-items: end;
		font-size: 0.8125rem;
		font-weight: 600;
		line-height: 1.4;
		color: var(--color-ink-2);
		font-feature-settings: "tnum";
		white-space: nowrap;
	}

	/* The Voice button on the left, what is held while playing on the right. */
	.foot {
		grid-area: more;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 4px var(--spacing-s-1);
		min-width: 0;
	}

	/* The Voice button and the row beside it each give way to two short lines before the row
	   wraps, so the button keeps its spot when its words change. It stays 44px tall. */
	@container reader (width < 861px) {
		.voice,
		.foot > .more {
			flex: 1 1 min-content;
			max-width: max-content;
		}
	}

	.voice {
		display: inline-flex;
		align-items: center;
		gap: var(--spacing-s-1);
		padding-block: 0;
		padding-inline: var(--spacing-s-1) var(--spacing-s-2);
		line-height: 1.2;
		text-align: start;
	}

	.voice :global(.icon) {
		flex-shrink: 0;
	}

	.voice .line {
		white-space: nowrap;
	}

	/* The button takes the free room first, so "Back to RSVP" takes one line where it fits (a
	   390px phone). Both still start from their narrowest, so the row wraps where it did. */
	@container reader (width < 861px) {
		.voice {
			flex-grow: 100;
			padding-inline-end: var(--spacing-s-1);
		}
	}

	.voice.at-bar {
		display: none;
	}

	/* A narrow phone held sideways: the bottom row beside the transport is too short for the
	   button, so it goes in the top bar, between New text and the tools, which is the same
	   in every mode. */
	@media (640px <= width < 830px) and (max-height: 480px) {
		/* Right after New text, so its start stays put when its words change. */
		.voice.at-bar {
			display: inline-flex;
			margin-inline-end: auto;
		}

		.voice.at-foot {
			display: none;
		}
	}

	.more {
		position: relative;
		margin-inline-start: auto;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--spacing-s-2);
	}

	/* On a phone the row stays one row: Check yourself takes two lines first. */
	@container reader (width < 861px) {
		.more {
			flex-wrap: nowrap;
			gap: var(--spacing-s-1);
		}

		.more .check-open {
			line-height: 1.2;
			text-align: start;
		}
	}

	/* Shown only while paused, in their place: the bar keeps its size while the words play. */
	[data-held] {
		visibility: hidden;
	}

	/* Play in the middle, two rewinds on the left, compact paragraph & chapter pairs on the
	   right on mobile (splitting left=back, right=forward on wide viewports). Subgrids let
	   both ARIA groups share the grid around Play. */
	.transport {
		grid-area: transport;
		display: grid;
		grid-template-columns: repeat(4, auto);
		grid-template-rows: auto auto;
		justify-content: center;
		align-items: center;
		gap: var(--spacing-s-1) var(--spacing-s-1);
	}

	.play {
		grid-column: 2;
		grid-row: 1 / 3;
		display: grid;
		place-items: center;
		width: 3.5rem;
		height: 3.5rem;
		margin-inline: var(--spacing-s-1);
		border-radius: 50%;
		background: var(--color-accent);
		color: var(--color-on-accent);
		cursor: pointer;
		transition: background-color var(--motion-quick) var(--motion-ease);
	}

	.play:hover {
		background: var(--color-accent-hover);
	}

	.rewinds,
	.skips {
		grid-column: 1 / -1;
		grid-row: 1 / -1;
		display: grid;
		grid-template-columns: subgrid;
		grid-template-rows: subgrid;
		pointer-events: none;
	}

	.rewinds > button,
	.skips > button {
		pointer-events: auto;
		min-height: 2.25rem;
		padding: 0 var(--spacing-s-2);
		white-space: nowrap;
	}

	.rewinds > button:disabled,
	.skips > button:disabled {
		border-color: var(--color-ink-3);
		color: var(--color-ink-3);
		cursor: default;
	}

	.rewinds > button:disabled:hover,
	.skips > button:disabled:hover {
		background: transparent;
	}

	.rewinds > .icon-skip,
	.skips > .icon-skip {
		display: inline-grid;
		place-items: center;
		min-width: 2.75rem;
		padding: 0;
	}

	@container reader (width < 861px) {
		.transport {
			row-gap: 4px;
		}

		.rewinds > button,
		.skips > button {
			min-height: 44px;
			min-width: 44px;
		}

		.play {
			margin-inline: 0;
		}
	}

	/* The largest phones on their side are past 861px. Their buttons are still for thumbs. */
	@media (640px <= width < 1000px) and (max-height: 480px) {
		.transport {
			row-gap: 4px;
		}

		.rewinds > button,
		.skips > button {
			min-height: 44px;
			min-width: 44px;
		}

		.play {
			margin-inline: 0;
		}
	}

	@media (max-width: 359px) {
		.rewinds > button:not(.icon-skip) {
			padding-inline: var(--spacing-s-1);
		}
	}

	.rewinds > :nth-child(1) {
		grid-area: 1 / 1;
	}

	.rewinds > :nth-child(2) {
		grid-area: 2 / 1;
	}

	.rewinds > :nth-child(3) {
		grid-area: 1 / 3;
	}

	.rewinds > :nth-child(4) {
		grid-area: 2 / 3;
	}

	.skips > :nth-child(1) {
		grid-area: 1 / 4;
	}

	.skips > :nth-child(2) {
		grid-area: 2 / 4;
	}

	/* A phone shows what a thumb needs while reading, and no more. Muting, the Speed Zones and
	   feedback are in the settings panel; the keys need a keyboard. */
	@media (max-width: 860px), (max-width: 999px) and (max-height: 480px) {
		.tools > .mute,
		/* The list itself stays: a small window with a keyboard opens it with "?". */
		.tools > .keys > :global(button),
		.feedback,
		.place > .second {
			display: none;
		}

		.speed {
			column-gap: 4px;
		}

		.usual-speed.at-speed {
			font-size: var(--type-caption);
		}

		/* Play stays in the middle: the buttons on its right are together as wide as the
		   rewinds on its left. */
		.transport {
			--side: 7.75rem;
			/* The buttons on the right give way first, where the text is set very large. */
			grid-template-columns:
				minmax(min-content, var(--side)) auto
				repeat(2, minmax(44px, calc((var(--side) - var(--spacing-s-1)) / 2)));
		}

		/* A text with no Chapters has no Chapter buttons: the paragraph pair takes their room,
		   back over forward, as the rewinds are. */
		.chapterless [data-unit="chapter"] {
			display: none;
		}

		/* Not with very large text, whose own layout is below. */
		@container reader (width >= 19.5rem) {
			.chapterless .rewinds > [data-unit="paragraph"] {
				grid-area: 1 / 3 / 2 / 5;
			}

			.chapterless .skips > [data-unit="paragraph"] {
				grid-area: 2 / 3 / 3 / 5;
			}
		}
	}

	@media (max-width: 359px), (640px <= width < 1000px) and (max-height: 480px) {
		.transport {
			--side: 6.5rem;
		}
	}

	/* With the room of a Chapter pair, the paragraph buttons say what they are. */
	.words {
		display: none;
	}

	/* In rem, so very large text goes back to the icon. */
	@container reader (22.5rem <= width < 861px) {
		.chapterless .words {
			display: inline;
		}

		.chapterless :global(.icon):has(~ .words) {
			display: none;
		}
	}

	@media (min-width: 861px), (min-width: 640px) and (max-height: 480px) {
		.chapterless .words {
			display: none;
		}

		.chapterless :global(.icon):has(~ .words) {
			display: block;
		}
	}

	/* A phone held upright. On its side the Speed Zones take no height of their own. */
	@media (max-width: 860px) and (min-height: 481px), (max-width: 639px) {
		.controls,
		.controls:has(> .zones:empty) {
			grid-template-areas:
				"transport transport"
				"speed place"
				"more more";
		}

		.controls {
			column-gap: var(--spacing-s-1);
		}

		/* Listen marks the place in its text, and has no speed to share a row with. */
		.controls:not(.lesson) > .zones,
		.controls:has(> .zones:empty) > .place {
			display: none;
		}

		/* A Lesson can ask for a Speed Zone by name, so there they stay. */
		.controls.lesson:not(:has(> .zones:empty)) {
			grid-template-areas:
				"transport transport"
				"speed place"
				"zones zones"
				"more more";
		}

		.usual-speed.at-speed {
			display: inline-flex;
		}
	}

	@container reader (min-width: 1200px) {
		.transport {
			grid-template-columns: repeat(7, auto);
			grid-template-rows: auto;
		}

		.play {
			grid-column: 5;
			grid-row: 1;
		}

		.rewinds > :nth-child(1) {
			grid-area: 1 / 1;
		}

		.rewinds > :nth-child(2) {
			grid-area: 1 / 2;
		}

		.rewinds > :nth-child(3) {
			grid-area: 1 / 3;
		}

		.rewinds > :nth-child(4) {
			grid-area: 1 / 4;
		}

		.skips > :nth-child(1) {
			grid-area: 1 / 6;
		}

		.skips > :nth-child(2) {
			grid-area: 1 / 7;
		}
	}

	/* Large text on a phone (200%, say) has no room for the rewinds beside Play: Play takes
	   a row of its own, the two rewinds the row under it, and the four icons the next. The
	   bar grows, and nothing covers anything. Normal text on a 320px phone keeps the row. */
	@container reader (width < 19.5rem) {
		.transport {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			grid-template-rows: auto auto auto;
		}

		.play {
			grid-area: 1 / 1 / 2 / -1;
			justify-self: center;
		}

		.rewinds > button:not(.icon-skip) {
			min-width: 0;
			padding-inline: var(--spacing-s-1);
			line-height: 1.2;
			white-space: normal;
		}

		.rewinds > .icon-skip,
		.skips > .icon-skip {
			justify-self: center;
			min-width: 44px;
		}

		/* The modes wrap rather than run off the screen. */
		.modes {
			flex-wrap: wrap;
			justify-content: center;
		}

		/* The first-time hint would sit on the word: the stage has no room above it. */
		.first-cue {
			display: none;
		}

		.rewinds > :nth-child(1) {
			grid-area: 2 / 1 / 3 / 3;
		}

		.rewinds > :nth-child(2) {
			grid-area: 2 / 3 / 3 / 5;
		}

		.rewinds > :nth-child(3) {
			grid-area: 3 / 1;
		}

		.rewinds > :nth-child(4) {
			grid-area: 3 / 2;
		}

		.skips > :nth-child(1) {
			grid-area: 3 / 3;
		}

		.skips > :nth-child(2) {
			grid-area: 3 / 4;
		}
	}

	/* Narrower still for the text: each rewind takes a row. */
	@container reader (width < 12.5rem) {
		.transport {
			grid-template-rows: auto auto auto auto;
		}

		.rewinds > :nth-child(1) {
			grid-area: 2 / 1 / 3 / -1;
		}

		.rewinds > :nth-child(2) {
			grid-area: 3 / 1 / 4 / -1;
		}

		.rewinds > :nth-child(3) {
			grid-area: 4 / 1;
		}

		.rewinds > :nth-child(4) {
			grid-area: 4 / 2;
		}

		.skips > :nth-child(1) {
			grid-area: 4 / 3;
		}

		.skips > :nth-child(2) {
			grid-area: 4 / 4;
		}
	}

	/* The stage is the room the bars leave, which the reading area and the controls share.
	   app.css sizes it; Check yourself fills it and covers both. */
	.stage {
		position: relative;
		display: flex;
		flex-direction: column;
	}

	/* What the open panel covers is also kept from the screen reader and the keyboard
	   (inert), and not drawn, so nothing shows through. */
	.stage > [inert] {
		visibility: hidden;
	}

	/* The reading area fills the stage; the Session-end panel sits inside it. */
	.reading {
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}

	.focus-start {
		position: fixed;
		outline: none;
	}

	/* Off screen until the keyboard reaches it, then pinned top left over the text. */
	.leave {
		position: fixed;
		top: var(--spacing-s-1);
		left: var(--spacing-gutter);
		z-index: 10;
		background: var(--color-paper);
	}

	.leave:not(:focus-visible) {
		clip-path: inset(50%);
		width: 1px;
		height: 1px;
		overflow: hidden;
		white-space: nowrap;
		padding: 0;
		border: 0;
	}
</style>
