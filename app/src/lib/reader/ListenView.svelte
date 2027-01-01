<script lang="ts">
import {
	baseLanguage,
	listenLanguage,
	readPlan,
	snapshotHasFeature,
	snapshotLimit,
} from "@speeedy/contracts";
import {
	createAudioClock,
	findChapters,
	type SpeechClock,
} from "@speeedy/engine";
import { onDestroy, onMount, untrack } from "svelte";
import { onSignedInChange } from "#lib/account/signed-in.ts";
import { audio } from "#lib/audio/instance.ts";
import { gainFor } from "#lib/audio/system.ts";
import { library } from "#lib/library/instance.ts";
import { languageName } from "#lib/library/languages.ts";
import { m } from "#lib/paraglide/messages.js";
import { trackEvent } from "#lib/telemetry.ts";
import { voiceCache } from "#lib/voice/audio-cache.ts";
import { canUseOnDeviceVoice, onDeviceVoice } from "#lib/voice/instance.ts";
import {
	createKokoroSpeaker,
	type FallbackReason,
	isKokoroVoice,
	KOKORO_VOICE,
} from "#lib/voice/kokoro-speaker.ts";
import type { OnDeviceState, OnDeviceVoice } from "#lib/voice/on-device.ts";
import { voiceRating } from "#lib/voice/rating.ts";
import {
	DEFAULT_SAMPLE_VOICES,
	isSampleVoice,
	sampleForDocument,
	sampleVoiceId,
	sampleVoiceLike,
} from "#lib/voice/sample-audio.ts";
import { createSampleSpeaker } from "#lib/voice/sample-speaker.ts";
import { createServerRenderer } from "#lib/voice/server-renderer.ts";
import {
	createServerSpeaker,
	type VoiceStatus,
} from "#lib/voice/server-speaker.ts";
import {
	answered,
	consentFor,
	noticeHidden,
} from "#lib/voice/server-voice-consent.ts";
import { serverVoice, serverVoices } from "#lib/voice/server-voices.ts";
import { readVoiceHours, type VoiceHours } from "#lib/voice/voice-hours.ts";
import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import { WORD_HOLD_PX } from "./display/flash.ts";
import ListenControls from "./ListenControls.svelte";
import { browserSpeech } from "./listen/browser.ts";
import {
	createListener,
	type Highlight,
	type Listener,
} from "./listen/listener.ts";
import {
	attachMediaSession,
	browserMediaDevice,
} from "./listen/media-session.ts";
import {
	type ListenPrefs,
	type ListenViewChoice,
	loadPrefs,
	saveChangedPrefs,
	stepRate,
	withRate,
	withView,
	withVoice,
} from "./listen/prefs.ts";
import {
	loadSentenceOnly,
	rememberSentenceOnly,
} from "./listen/sentence-only.ts";
import {
	createSleepTimer,
	createVoiceFade,
	type SleepChoice,
	type SleepTimer,
} from "./listen/sleep.ts";
import { routeSpeaker, type Speaker, takeOver } from "./listen/speaker.ts";
import { stageWord } from "./listen/stage-word.ts";
import { recordListenPrefs } from "./listen/synced-listen.ts";
import { listenView } from "./listen/view-choice.svelte.ts";
import { pickVoice, type VoiceLike } from "./listen/voices.ts";
import type { ModeProps } from "./modes.ts";
import PacerView from "./PacerView.svelte";
import type { PacerDom } from "./pacer/dom.ts";
import {
	type PausedPlace,
	type PausedSentence,
	pausedSentence,
} from "./paused.ts";
import WordStage from "./WordStage.svelte";

let {
	engine,
	doc,
	autoplay = true,
	clock,
	language,
	title,
	aids,
	play,
	pauseView = "focus",
	count = null,
}: ModeProps = $props();

/** A drag along the progress bar speaks once it has stopped for this long. */
const SEEK_SETTLE_MS = 150;

// The browser's voice cannot be routed through Web Audio, so the voice volume is set on each
// sentence instead. Ducking of the ambient bed follows the Engine's play and pause.
const speech = browserSpeech(window, () =>
	gainFor(audio().prefs.volumes.voice),
);
const storage = deviceStorage();

let prefs = $state<ListenPrefs>(loadPrefs(storage));
let voices = $state.raw<readonly VoiceLike[]>([]);
let status = $state<"idle" | "speaking" | "blocked" | "failed">("idle");
let wordSync = $state<"unknown" | "word" | "sentence">("unknown");
let listener: Listener | undefined;
let sleep: SleepTimer | undefined;
let sleepChoice = $state<SleepChoice>("off");
let sleepMinutes = $state<number | null>(null);
// The view the reader chose: the running text, or the spoken word alone. Kept on this device
// only. A voice that reports sentences only shows the full text instead, and the choice stays.
// The Voice button hands its view over directly, so a store that is full or blocked keeps it.
let wanted = $state<ListenViewChoice>(
	untrack(() => listenView.asked ?? prefs.view ?? "fulltext"),
);
listenView.asked = undefined;
/** The One-word view was chosen, and the voice speaking cannot say which word it is on. */
const sentenceOnly = $derived(wanted === "word" && wordSync === "sentence");
/** The view on the page. */
const view = $derived<ListenViewChoice>(sentenceOnly ? "fulltext" : wanted);
listenView.current = untrack(() => view);
let playing = $state(false);
// Paused, the One-word view shows the paused view chosen for RSVP. Like RSVP, it opens on
// a pause: a text not played yet shows its word.
let paused = $state(false);
/** Where the word on the stage sits in the text. */
let place = $state.raw<PausedPlace | null>(null);
let wordStage = $state.raw<WordStage>();
/** The full text's marking, when it is on the page. */
const markers = new Set<(mark: Highlight) => void>();
const oneWord = $derived(view === "word");
const counting = $derived(count !== null);
const pausedFull = $derived(
	oneWord && paused && !counting && pauseView === "fulltext",
);
const contextView = $derived(
	oneWord && paused && !counting && pauseView === "context",
);
/** The paused sentence, worked out only while the paused view shows it. */
const sentence = $derived<PausedSentence | null>(
	contextView && place ? pausedSentence(doc, place) : null,
);
const inContext = $derived(contextView && sentence !== null);
/** The word drawn with the page, so a prerendered page already shows it. */
const firstWord = untrack(() =>
	stageWord(doc, engine.timeline.frames, undefined, engine.index),
);
/**
 * While the voice plays, every word is held to the limit RSVP keeps above 350 WPM, at any
 * voice speed: a voice says short words faster than its average pace.
 */
const hold = () => (engine.playing ? WORD_HOLD_PX : null);

// The stage arriving, and a change of how words look, draw the word again.
$effect(() => {
	void [wordStage, aids];
	drawWord();
});

// The reader shell lists the settings of the view on the page. A view that opens again opens
// on its word, as when the reader picks it.
$effect(() => {
	const now = view;
	untrack(() => {
		if (listenView.current === now) return;
		listenView.current = now;
		paused = false;
	});
});

// The voices that make their own audio play through this, so the sleep timer can fade them.
const voiceFade = createVoiceFade(audio());

// Built-in sample documents ship with pre-generated Server Voice audio and Word Timings,
// free for everyone without touching Voice Hours or calling any Worker voice route.
const sample = untrack(() => sampleForDocument(doc));
const sampleVoices = sample
	? DEFAULT_SAMPLE_VOICES.map((voice) =>
			sampleVoiceLike(voice, m.listen_sample_voice({ name: voice.name })),
		)
	: [];
let sampleChoice = $state<string | null>(sampleVoices[0]?.voiceURI ?? null);
const consentKey = "speeedy.server-voices";
const code = $derived(baseLanguage(language));
let consent = $state<unknown>(readJson(storage, consentKey));
let pending = $state<string>();
let plus = $state(false);
/** Who is signed in, once the Voice Hours read says. Sentences and consent go with it. */
let account = $state<string>();
/** The plan's Voice Hours limit, extra hours included: the "used up" note names it. */
let planHours = $state(0);
let hours = $state.raw<VoiceHours>();
let voiceStatus = $state<VoiceStatus>(null);
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

/** Counts sign-in changes, so a read that began before one is dropped. */
let signIns = 0;

/**
 * What this device keeps now. This page's own copy where storage is blocked, or where it still
 * holds the plain `true` this page has tied to an Account since: that write failed.
 */
function keptConsent(): unknown {
	const kept = readJson(storage, consentKey) ?? consent;
	return kept === true ? consent : kept;
}

async function refreshHours() {
	const before = signIns;
	const current = await readVoiceHours();
	if (!current || before !== signIns) return;
	hours = current;
	account = current.account;
	// An answer given before consent was tied to an Account is tied to this one. Read again:
	// another tab may have tied it to the Account signed in before.
	const kept = keptConsent();
	consent = consentFor(kept, account).stored;
	if (consent !== kept) writeJson(storage, consentKey, consent);
}

// A burst of short sentences needs one meter update, after outstanding reservations settle.
function scheduleRefresh() {
	if (refreshTimer) return;
	refreshTimer = setTimeout(() => {
		refreshTimer = undefined;
		void refreshHours();
	}, 5000);
}

onMount(() => {
	// Saved audio follows the last clear from this text on. A Listen open when the synced
	// Library was removed saves nothing more of it (security L1).
	void voiceCache.startSaving();
	if (sample || code !== "en") return;
	let asked = 0;
	const readServerPlan = () => {
		const mine = ++asked;
		void readPlan((path) => fetch(path)).then((plan) => {
			if (mine !== asked || !snapshotHasFeature(plan, "serverVoices")) return;
			plus = true;
			planHours = snapshotLimit(plan, "voiceHoursPerMonth");
			void refreshHours();
		});
	};
	readServerPlan();
	// Signed in or out here or in another tab: Server Voices follow the Account signed in now.
	// Listen stops, so the next Account's Voice Hours pay only for what its reader plays, and
	// its own consent is read before its text goes anywhere (security L2).
	const stopListening = onSignedInChange(() => {
		signIns++;
		engine.pause();
		plus = false;
		hours = undefined;
		account = undefined;
		pending = undefined;
		readServerPlan();
	});
	return () => {
		asked++;
		stopListening();
		clearTimeout(refreshTimer);
	};
});

const agreed = $derived(consentFor(consent, account).agreed);
const selectedServer = $derived(
	plus && agreed && code === "en" ? serverVoice(prefs.voices.en) : undefined,
);
const canSpeak = $derived(
	Boolean(speech || sampleVoices.length || selectedServer),
);

$effect(() => {
	if (!selectedServer) return;
	const controller = new AbortController();
	void fetch("/api/voice/warm", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: "{}",
		signal: controller.signal,
	}).catch(() => {});
	return () => controller.abort();
});

const serverNote = $derived.by(() => {
	switch (voiceStatus) {
		case "preparing":
			return m.listen_server_preparing();
		case "starting":
			return m.listen_server_starting();
		case "offline":
			return m.listen_server_offline();
		case "ended":
			return m.listen_server_ended();
		case "cap":
			return hours
				? m.listen_server_cap({ limit: hours.limit, date: hours.reset })
				: m.listen_server_cap_no_date({ limit: planHours });
		case "busy":
			return m.listen_server_busy();
		default:
			return null;
	}
});

// The on-device voice speaks English only, and needs a worker, Cache Storage and Web Audio.
// Checking whether it is downloaded reads the cache alone: no worker starts and no host is
// asked until the reader agrees to the download.
const onDevice: OnDeviceVoice | undefined =
	speech &&
	baseLanguage(untrack(() => language)) === "en" &&
	canUseOnDeviceVoice()
		? onDeviceVoice()
		: undefined;
let device = $state.raw<OnDeviceState | undefined>(onDevice?.state);
/** Why the on-device voice stopped, if it did: it failed, or it cannot keep up here. */
let gaveWay = $state<FallbackReason | null>(null);
const stopDevice = onDevice?.subscribe(() => {
	device = onDevice.state;
});
if (onDevice?.state.phase === "unknown") void onDevice.check();
onDestroy(() => stopDevice?.());

/** Downloaded: offered in the voice list. A failed voice stays there, so it can be tried again. */
const deviceReady = $derived(
	device?.phase === "downloaded" ||
		device?.phase === "loading" ||
		device?.phase === "ready" ||
		device?.phase === "failed",
);
const deviceVoice = { ...KOKORO_VOICE, name: m.listen_on_device_voice() };

const stopVoices = speech?.voices.subscribe((list) => {
	voices = list;
});
onDestroy(() => {
	stopVoices?.();
	speech?.voices.dispose();
});

const pickedSample = $derived(
	sampleChoice
		? sampleVoices.find((voice) => voice.voiceURI === sampleChoice)
		: undefined,
);
// On a sample document, the pre-generated Server Voice leads unless the reader picks another.
// The on-device voice is used only when the reader chose it: never picked on its own.
const choice = $derived(
	pickedSample
		? { voice: pickedSample, matched: true }
		: selectedServer
			? { voice: selectedServer, matched: true }
			: deviceReady && prefs.voices[code ?? "und"] === KOKORO_VOICE.voiceURI
				? { voice: deviceVoice, matched: true }
				: pickVoice(voices, language, prefs.voices[code ?? "und"]),
);
/** The Device Voices for this document, downloaded and browser. */
const offered = $derived.by(() => {
	const same = code
		? voices.filter((voice) => baseLanguage(voice.lang) === code)
		: [];
	const browser = same.length > 0 ? same : voices;
	return deviceReady ? [deviceVoice, ...browser] : browser;
});

// A change of voice or speed, from the reader or from a late voice list, carries on from the
// Cursor. The Listener ignores a voice it already has. Read before the Listener is made, so
// a change made meanwhile still reaches it.
$effect(() => {
	const voice = choice.voice;
	listener?.setVoice(voice);
});
$effect(() => {
	const rate = prefs.rate;
	listener?.setRate(rate);
});

const languageNote = $derived.by(() => {
	// Only for a text that is not English, and only once the browser has told us its voices.
	if (!code || code === "en" || voices.length === 0) return null;
	const name = languageName(code);
	return choice.voice
		? m.listen_note_voice({ language: name, voice: choice.voice.name })
		: m.listen_note_no_voice({ language: name });
});

const problem = $derived(
	!canSpeak
		? m.listen_unsupported()
		: status === "blocked"
			? m.listen_blocked()
			: status === "failed"
				? m.listen_failed()
				: null,
);

/** How the sentence-only note offers the on-device voice: only for English, on a device that runs it. */
const offerDevice = $derived.by((): "use" | "download" | null => {
	if (!sentenceOnly || !onDevice || gaveWay !== null) return null;
	if (device?.phase === "absent") return "download";
	return device?.phase === "downloaded" ||
		device?.phase === "loading" ||
		device?.phase === "ready"
		? "use"
		: null;
});

const deviceNote = $derived(
	gaveWay === "slow"
		? m.listen_on_device_slow()
		: gaveWay === "failed"
			? m.listen_on_device_failed()
			: null,
);

const unavailableSpeaker: Speaker = {
	speak(_job, handlers) {
		handlers.error("failed");
	},
	cancel() {},
};

/**
 * Listen's Speaker: pre-generated static audio for sample Server Voices, the on-device voice
 * for its own sentences, and the browser's for the rest. Static and on-device voices play
 * through the voice bus on the audio Clock and fall back to the browser's voice on failure.
 */
function speakerFor(
	browser: Speaker | undefined,
	device: OnDeviceVoice | undefined,
) {
	const fallback = browser ?? unavailableSpeaker;
	// A voice that gives way hands its sentence to the browser voice that reads this language,
	// named, so what this device learns of it is kept under its own name.
	const browserStandIn = takeOver(
		fallback,
		() => pickVoice(voices, language).voice,
	);
	const sound = voiceFade.audio;
	const clock = createAudioClock(() => sound.context);
	let own: Speaker | undefined;
	const sampleSpeakers = new Map<string, Speaker>();
	const makeDevice = (temporary = false) => {
		if (!device) return fallback;
		return createKokoroSpeaker({
			render: (sentence, speed, signal) =>
				device.render(sentence, speed, signal),
			audio: sound,
			clock,
			fallback: browserStandIn,
			onFallback: (reason) => {
				if (temporary) return;
				gaveWay = reason;
				// A failed voice is made again if the reader picks it again.
				if (reason === "failed") own = undefined;
				chooseVoice(undefined);
			},
			onPlayed: (seconds) => voiceRating().played("kokoro", seconds),
		});
	};
	const makeSample = (voiceId: string) =>
		createSampleSpeaker({
			sampleId: sample?.id ?? "",
			voiceId,
			audio: sound,
			clock,
			fallback: browser && browserStandIn,
			onFallback: () => {
				sampleChoice = null;
			},
		});
	let server: { id: string; speaker: Speaker } | undefined;
	let backup: Speaker | undefined;
	const deviceFallback = routeSpeaker(() => {
		if (!deviceReady || device?.state.phase === "failed") return browserStandIn;
		backup ??= takeOver(makeDevice(true), () => deviceVoice);
		return backup;
	});
	return routeSpeaker((voice) => {
		const remote = serverVoice(voice?.voiceURI);
		if (remote && remote === selectedServer) {
			if (server?.id !== remote.id) {
				server = {
					id: remote.id,
					speaker: createServerSpeaker({
						audio: sound,
						clock,
						fallback: deviceFallback,
						status: (note) => {
							voiceStatus = note;
						},
						render: createServerRenderer({
							audio: sound,
							cache: voiceCache,
							voice: remote.id,
							onUsageChange: scheduleRefresh,
							account: () => untrack(() => account),
						}),
					}),
				};
			}
			return server.speaker;
		}
		if (sample && isSampleVoice(voice)) {
			const voiceId = sampleVoiceId(voice);
			if (voiceId) {
				let created = sampleSpeakers.get(voiceId);
				if (!created) {
					created = makeSample(voiceId);
					sampleSpeakers.set(voiceId, created);
				}
				return created;
			}
		}
		if (!device || !isKokoroVoice(voice)) return fallback;
		own ??= makeDevice();
		return own;
	});
}

function asSpeechClock(value: unknown): SpeechClock {
	const candidate = value as Partial<SpeechClock> | undefined;
	if (!candidate || typeof candidate.advance !== "function") {
		throw new Error("Listen needs the speech Clock.");
	}
	return candidate as SpeechClock;
}

// The Listener, the sleep timer and the lock screen's controls belong to Listen, not to a
// view of it: changing view while the voice speaks never stops, restarts or skips it.
// Leaving pauses the Engine, like every mode's view.
$effect(() => {
	const current = engine;
	const document = doc;
	playing = current.playing;
	const stops = [
		current.on("play", () =>
			untrack(() => {
				playing = true;
				paused = false;
				drawWord();
			}),
		),
		current.on("pause", () =>
			untrack(() => {
				playing = false;
				paused = true;
				drawWord();
			}),
		),
		current.on("end", () =>
			untrack(() => {
				playing = false;
				paused = true;
				drawWord();
			}),
		),
		// A rewind, a tap or a seek moves the Cursor, inside the sentence too.
		current.on("seek", () => untrack(drawWord)),
	];
	// Tracked: a Server Voice that becomes usable once Plus is known makes the Listener then.
	if (!canSpeak) {
		// Nothing can speak, so nothing plays: Play shows the notice and the Cursor stays.
		stops.push(current.on("play", () => current.pause()));
		return () => {
			current.pause();
			for (const stop of stops) stop();
		};
	}
	const made = untrack(() =>
		createListener({
			engine: current,
			document,
			clock: asSpeechClock(clock),
			speaker: speakerFor(speech?.speaker, onDevice),
			language,
			voice: choice.voice,
			rate: prefs.rate,
			seekDelayMs: SEEK_SETTLE_MS,
			sentenceOnly: loadSentenceOnly(storage),
			onLearn: (voice, reportsWords) =>
				rememberSentenceOnly(storage, voice.voiceURI, reportsWords),
		}),
	);
	listener = made;

	const timer = createSleepTimer({
		engine: current,
		chapters: findChapters(document),
		fade: voiceFade,
	});
	sleep = timer;
	stops.push(
		timer.subscribe(() => {
			sleepChoice = timer.choice;
			sleepMinutes = timer.minutesLeft;
		}),
	);
	// Listen plays on with the page hidden, where the browser lets it: the device shows it.
	stops.push(
		untrack(() =>
			attachMediaSession({
				engine: current,
				play,
				title: title ?? m.reader_reading(),
				artist: m.site_name(),
				device: browserMediaDevice(),
			}),
		),
	);

	const show = () =>
		untrack(() => {
			status = made.status;
			wordSync = made.wordSync;
			const mark = made.highlight;
			if (mark) for (const marker of markers) marker(mark);
			drawWord();
		});
	stops.push(made.subscribe(show));
	show();

	// One start per visit to Listen; pausing and playing again is not another.
	let started = false;
	stops.push(
		current.on("play", () => {
			if (started) return;
			started = true;
			trackEvent("listen_start", {
				document_language: listenLanguage(untrack(() => language)),
				view: untrack(() => view),
			});
		}),
	);

	if (untrack(() => autoplay)) untrack(() => current.play());
	return () => {
		current.pause();
		for (const stop of stops) stop();
		timer.dispose();
		sleep = undefined;
		sleepChoice = "off";
		sleepMinutes = null;
		made.dispose();
		listener = undefined;
	};
});

/** The full text marks what the Listener's highlight marks: the spoken word or sentence. */
function follow(view: PacerDom, pane: HTMLElement) {
	let shown: Highlight | undefined;
	const mark = (next: Highlight) => {
		if (next === shown) return;
		shown = next;
		pane.dataset.granularity = next.kind;
		view.show({ block: next.block, from: next.from, to: next.to });
	};
	markers.add(mark);
	if (listener?.highlight) mark(listener.highlight);
	return () => {
		markers.delete(mark);
		delete pane.dataset.granularity;
	};
}

/**
 * Draw the One-word view's word: the word the voice reported, or the word at the Cursor
 * until it reports one. Called from the Engine's and the Listener's handlers, so everything
 * it reads is untracked.
 */
function drawWord() {
	untrack(() => {
		const shown = stageWord(
			doc,
			engine.timeline.frames,
			listener?.highlight,
			engine.index,
		);
		place = shown?.place ?? null;
		if (!wordStage || !shown) return;
		wordStage.show(shown);
		// A voice says short words in quick bursts: words appear at once, never faded.
		wordStage.flash(false);
	});
}

function chooseView(next: ListenViewChoice) {
	if (next === wanted) return;
	wanted = next;
	// The paused views open on a pause, as in RSVP: the reader asked for the word.
	paused = false;
	keepPrefs(withView(prefs, next));
}

function useDeviceVoice() {
	if (offerDevice === "download") void downloadVoice();
	else chooseVoice(KOKORO_VOICE.voiceURI);
}

/** Counts the reader's voice choices, so a download that ends later knows if one came after it. */
let voiceChoices = 0;
let gone = false;
onDestroy(() => {
	gone = true;
});

function chooseVoice(uri: string | undefined) {
	voiceChoices++;
	pending = undefined;
	if (serverVoice(uri)) {
		if (!plus || code !== "en") return;
		if (!agreed) {
			pending = uri;
			return;
		}
		gaveWay = null;
	}
	if (sample && uri && sampleVoices.some((voice) => voice.voiceURI === uri)) {
		sampleChoice = uri;
		return;
	}
	sampleChoice = null;
	if (uri === KOKORO_VOICE.voiceURI) gaveWay = null;
	keepPrefs(withVoice(prefs, language, uri, Date.now()));
}

/** Keeps Listen's preferences here, and a synced one in the Library too, which Sync sends. */
function keepPrefs(next: ListenPrefs) {
	const before = prefs;
	prefs = next;
	// Only what changed: another tab's speed, voices or view stay.
	saveChangedPrefs(storage, before, next);
	void Promise.resolve()
		.then(() => recordListenPrefs(library(), before, next))
		.catch(() => undefined);
}

/** Counts the answers, so one that waited for the Account gives way to a later one. */
let answers = 0;

/**
 * The answer is the Account's, so it is kept only once this page knows whose it is. Until then
 * a Device Voice reads.
 */
async function answerConsent(allow: boolean) {
	const mine = ++answers;
	const uri = pending;
	pending = undefined;
	const before = signIns;
	const asked = voiceChoices;
	if (account === undefined) await refreshHours();
	// Signed in or out meanwhile: the next Account is asked for itself. Answered again
	// meanwhile: the later answer is the one that counts.
	if (gone || before !== signIns || mine !== answers) return;
	if (account === undefined) {
		// Voice Hours could not be read. The question stays for another try.
		if (allow && asked === voiceChoices) pending = uri;
		return;
	}
	consent = answered(keptConsent(), account, allow);
	writeJson(storage, consentKey, consent);
	if (allow && asked === voiceChoices) chooseVoice(uri);
}

/** The reader agreed to the download: fetch the voice, then read with it. */
async function downloadVoice() {
	if (!onDevice) return;
	gaveWay = null;
	const asked = voiceChoices;
	// The download carries on whatever happens meanwhile. It picks the voice only if the reader
	// is still in Listen and chose no other voice since.
	const done = await onDevice.download();
	if (done && !gone && asked === voiceChoices)
		chooseVoice(KOKORO_VOICE.voiceURI);
}

function changeRate(direction: 1 | -1) {
	keepPrefs(withRate(prefs, stepRate(prefs.rate, direction)));
}
</script>

<PacerView
	{engine}
	{doc}
	{clock}
	{language}
	{aids}
	still
	seekable={playing ? undefined : pausedFull ? "sentence" : oneWord ? undefined : "word"}
	textHidden={oneWord && !pausedFull}
	{follow}
	label={m.listen_label()}
	testid="listen"
>
	{#snippet stage()}
		<WordStage
			bind:this={wordStage}
			first={firstWord}
			{aids}
			{hold}
			{count}
			sentence={inContext ? sentence : null}
			testPrefix="listen-"
		/>
	{/snippet}
	{#snippet below()}
		<ListenControls
			{canSpeak}
			{view}
			onview={chooseView}
			voices={offered}
			servers={sample ? sampleVoices : plus ? serverVoices : []}
			english={code === "en"}
			{hours}
			{serverNote}
			{pending}
			showNotice={!noticeHidden(consent)}
			onconsent={answerConsent}
			selected={choice.voice}
			rate={prefs.rate}
			onvoice={chooseVoice}
			onrate={changeRate}
			sleep={canSpeak ? sleepChoice : undefined}
			{sleepMinutes}
			onsleep={(choice) => sleep?.set(choice)}
			{languageNote}
			sentenceNote={wordSync === "sentence"}
			{sentenceOnly}
			{offerDevice}
			onusedevice={useDeviceVoice}
			{problem}
			device={onDevice ? device : undefined}
			ondownload={downloadVoice}
			{deviceNote}
		/>
	{/snippet}
</PacerView>
