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
import { audio } from "#lib/audio/instance.ts";
import { gainFor } from "#lib/audio/system.ts";
import { library } from "#lib/library/instance.ts";
import { languageName } from "#lib/library/languages.ts";
import { m } from "#lib/paraglide/messages.js";
import { trackEvent } from "#lib/telemetry.ts";
import {
	canUseOnDeviceVoice,
	onDeviceVoice,
	voiceCache,
} from "#lib/voice/instance.ts";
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
import { serverVoice, serverVoices } from "#lib/voice/server-voices.ts";
import { readVoiceHours, type VoiceHours } from "#lib/voice/voice-hours.ts";
import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import ListenControls from "./ListenControls.svelte";
import { browserSpeech } from "./listen/browser.ts";
import { createListener, type Listener } from "./listen/listener.ts";
import {
	attachMediaSession,
	browserMediaDevice,
} from "./listen/media-session.ts";
import {
	type ListenPrefs,
	loadPrefs,
	savePrefs,
	stepRate,
	withRate,
	withVoice,
} from "./listen/prefs.ts";
import {
	createSleepTimer,
	createVoiceFade,
	type SleepChoice,
	type SleepTimer,
} from "./listen/sleep.ts";
import { routeSpeaker, type Speaker } from "./listen/speaker.ts";
import { recordListenPrefs } from "./listen/synced-listen.ts";
import { pickVoice, type VoiceLike } from "./listen/voices.ts";
import type { ModeProps } from "./modes.ts";
import PacerView from "./PacerView.svelte";
import type { PacerDom } from "./pacer/dom.ts";

let {
	engine,
	doc,
	autoplay = true,
	clock,
	language,
	title,
	aids,
	play,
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
let consent = $state(readJson(storage, consentKey));
let pending = $state<string>();
let plus = $state(false);
/** The plan's Voice Hours limit, extra hours included: the "used up" note names it. */
let planHours = $state(0);
let hours = $state.raw<VoiceHours>();
let voiceStatus = $state<VoiceStatus>(null);
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

async function refreshHours() {
	const current = await readVoiceHours();
	if (current) hours = current;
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
	if (sample || code !== "en") return;
	let live = true;
	void readPlan((path) => fetch(path)).then((plan) => {
		if (!live || !snapshotHasFeature(plan, "serverVoices")) return;
		plus = true;
		planHours = snapshotLimit(plan, "voiceHoursPerMonth");
		void refreshHours();
	});
	return () => {
		live = false;
		clearTimeout(refreshTimer);
	};
});

const selectedServer = $derived(
	plus && consent === true && code === "en"
		? serverVoice(prefs.voices.en)
		: undefined,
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
// Cursor. The Listener ignores a voice it already has.
$effect(() => {
	listener?.setVoice(choice.voice);
});
$effect(() => {
	listener?.setRate(prefs.rate);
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
			fallback,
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
			fallback: browser,
			onFallback: () => {
				sampleChoice = null;
			},
		});
	let server: { id: string; speaker: Speaker } | undefined;
	let backup: Speaker | undefined;
	const deviceFallback = routeSpeaker(() => {
		if (!deviceReady || device?.state.phase === "failed") return fallback;
		backup ??= makeDevice(true);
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

function follow(view: PacerDom, pane: HTMLElement) {
	const current = engine;
	if (!canSpeak) {
		// Nothing can speak, so nothing plays: Play shows the notice and the Cursor stays.
		const stop = current.on("play", () => current.pause());
		return stop;
	}
	const made = createListener({
		engine: current,
		document: untrack(() => doc),
		clock: asSpeechClock(untrack(() => clock)),
		speaker: speakerFor(speech?.speaker, onDevice),
		language: untrack(() => language),
		voice: untrack(() => choice.voice),
		rate: untrack(() => prefs.rate),
		seekDelayMs: SEEK_SETTLE_MS,
	});
	listener = made;

	const timer = createSleepTimer({
		engine: current,
		chapters: findChapters(untrack(() => doc)),
		fade: voiceFade,
	});
	sleep = timer;
	const stopTimer = timer.subscribe(() => {
		sleepChoice = timer.choice;
		sleepMinutes = timer.minutesLeft;
	});
	// Listen plays on with the page hidden, where the browser lets it: the device shows it.
	const stopMedia = attachMediaSession({
		engine: current,
		play: untrack(() => play),
		title: untrack(() => title) ?? m.reader_reading(),
		artist: m.site_name(),
		device: browserMediaDevice(),
	});

	let shown: unknown;
	const show = () => {
		status = made.status;
		wordSync = made.wordSync;
		const mark = made.highlight;
		if (!mark || mark === shown) return;
		shown = mark;
		pane.dataset.granularity = mark.kind;
		view.show({ block: mark.block, from: mark.from, to: mark.to });
	};
	const stopListening = made.subscribe(show);
	show();

	// One start per visit to Listen; pausing and playing again is not another.
	let started = false;
	const stopStart = current.on("play", () => {
		if (started) return;
		started = true;
		trackEvent("listen_start", {
			document_language: listenLanguage(untrack(() => language)),
		});
	});

	return () => {
		stopStart();
		stopListening();
		stopMedia();
		stopTimer();
		timer.dispose();
		sleep = undefined;
		sleepChoice = "off";
		sleepMinutes = null;
		made.dispose();
		listener = undefined;
		delete pane.dataset.granularity;
	};
}

function chooseVoice(uri: string | undefined) {
	pending = undefined;
	if (serverVoice(uri)) {
		if (!plus || code !== "en") return;
		if (consent !== true) {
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
	savePrefs(storage, prefs);
	void Promise.resolve()
		.then(() => recordListenPrefs(library(), before, next))
		.catch(() => undefined);
}

function answerConsent(allow: boolean) {
	const uri = pending;
	pending = undefined;
	consent = allow;
	writeJson(storage, consentKey, allow);
	if (allow) chooseVoice(uri);
}

/** The reader agreed to the download: fetch the voice, then read with it. */
async function downloadVoice() {
	if (!onDevice) return;
	gaveWay = null;
	if (await onDevice.download()) chooseVoice(KOKORO_VOICE.voiceURI);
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
	autoplay={canSpeak ? autoplay : false}
	{follow}
	label={m.listen_label()}
	testid="listen"
>
	{#snippet below()}
		<ListenControls
			{canSpeak}
			voices={offered}
			servers={sample ? sampleVoices : plus ? serverVoices : []}
			english={code === "en"}
			{hours}
			{serverNote}
			{pending}
			showNotice={consent !== false}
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
			{problem}
			device={onDevice ? device : undefined}
			ondownload={downloadVoice}
			{deviceNote}
		/>
	{/snippet}
</PacerView>
