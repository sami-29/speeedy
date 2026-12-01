import type { Clock } from "@speeedy/engine";
import type { BufferLike, BufferSourceLike } from "../audio/system.ts";
import type {
	Speaker,
	SpeakHandlers,
	SpeakJob,
} from "../reader/listen/speaker.ts";
import type { VoiceAudio } from "./kokoro-speaker.ts";
import {
	type SampleSentenceTiming,
	type SampleTimingsFile,
	sampleAudioUrls,
} from "./sample-audio.ts";

/** Half a millisecond: audio time and word timings are rounded to milliseconds. */
const EPSILON = 0.0005;

export type SampleSpeakerOptions = {
	sampleId: string;
	voiceId: string;
	audio: VoiceAudio;
	/** The audio Clock: the time of the sound the reader hears now. */
	clock: Clock;
	/** Fetch implementation (overridden in unit tests). */
	fetch?: typeof globalThis.fetch;
	/** Browser voice fallback if static audio cannot be fetched or decoded. */
	fallback?: Speaker;
	onFallback?: () => void;
};

type LoadedSample = {
	timings: SampleTimingsFile;
	buffer: BufferLike;
};

type Playing = {
	source: BufferSourceLike;
	untick: () => void;
};

/**
 * Listen on pre-generated static sample audio. Fetches the sample's static `.json` timings
 * and `.m4a` AAC audio once from `/sample-audio/` (never calling any Worker voice route or
 * touching Voice Hours), decodes it once into an AudioBuffer, and plays each sentence slice
 * through the voice bus with exact word-by-word Word Timings on the audio Clock.
 */
export function createSampleSpeaker(options: SampleSpeakerOptions): Speaker {
	const { sampleId, voiceId, audio, clock } = options;
	const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);

	let token = 0;
	let playing: Playing | undefined;
	let voiceOn = false;
	let failed = false;
	let loadedPromise: Promise<LoadedSample> | undefined;
	let loadedValue: LoadedSample | undefined;

	const setActive = (on: boolean) => {
		if (voiceOn === on) return;
		voiceOn = on;
		audio.setVoiceActive(on);
	};

	const stopPlaying = () => {
		const was = playing;
		if (!was) return;
		playing = undefined;
		was.untick();
		was.source.onended = null;
		try {
			was.source.stop();
		} catch {
			// Already stopped or never started.
		}
		was.source.disconnect();
	};

	const giveWay = (job: SpeakJob, handlers: SpeakHandlers) => {
		if (!failed) {
			failed = true;
			options.onFallback?.();
		}
		if (options.fallback) {
			options.fallback.speak({ ...job, voice: undefined }, handlers);
		} else {
			handlers.error("failed");
		}
	};

	const load = async (): Promise<LoadedSample> => {
		if (loadedValue) return loadedValue;
		if (loadedPromise) return loadedPromise;

		loadedPromise = (async () => {
			const context = audio.context;
			if (!context || typeof context.decodeAudioData !== "function") {
				throw new Error("AudioContext.decodeAudioData unavailable");
			}
			const urls = sampleAudioUrls(sampleId, voiceId);
			const [timingsRes, audioRes] = await Promise.all([
				fetchImpl(urls.timings),
				fetchImpl(urls.audio),
			]);
			if (!timingsRes.ok || !audioRes.ok) {
				throw new Error("Failed to fetch static sample audio");
			}
			const [timings, rawAudio] = await Promise.all([
				timingsRes.json() as Promise<SampleTimingsFile>,
				audioRes.arrayBuffer(),
			]);
			const buffer = await context.decodeAudioData(rawAudio);
			loadedValue = { timings, buffer };
			return loadedValue;
		})().catch((error: unknown) => {
			loadedPromise = undefined;
			throw error;
		});

		return loadedPromise;
	};

	const findSentence = (
		timings: SampleTimingsFile,
		sentenceText: string,
	): SampleSentenceTiming | undefined => {
		const exact = timings.sentences.find(
			(entry) => entry.text === sentenceText,
		);
		if (exact) return exact;
		const trimmed = sentenceText.trim();
		return timings.sentences.find((entry) => entry.text.trim() === trimmed);
	};

	const play = (
		mine: number,
		loaded: LoadedSample,
		job: SpeakJob,
		handlers: SpeakHandlers,
	) => {
		const context = audio.context;
		const bus = audio.buses?.voice;
		if (!context || !bus) {
			giveWay(job, handlers);
			return;
		}
		const sentenceText = job.sentence?.text ?? job.text;
		const at = job.sentence ? job.sentence.at : 0;
		const entry = findSentence(loaded.timings, sentenceText);
		if (!entry) {
			giveWay(job, handlers);
			return;
		}

		// Find the first word at or before `at` when resuming mid-sentence.
		let first = 0;
		if (at > 0) {
			for (let i = 0; i < entry.words.length; i++) {
				const word = entry.words[i];
				if (word && word[0] <= at) first = i;
			}
		}
		const fromInSentence = at > 0 ? (entry.words[first]?.[1] ?? 0) : 0;
		const sliceStart = entry.start + fromInSentence;
		const sliceDuration = Math.max(entry.end - sliceStart, 0);

		handlers.start();
		if (mine !== token) return;
		if (sliceDuration <= 0) {
			handlers.end();
			return;
		}

		const rate = Number.isFinite(job.rate) && job.rate > 0 ? job.rate : 1;
		const words = entry.words.slice(first).map(([offset, start]) => ({
			charIndex: Math.max(offset - at, 0),
			start: Math.max(start - fromInSentence, 0),
		}));

		const source = context.createBufferSource();
		source.buffer = loaded.buffer;
		if (source.playbackRate) source.playbackRate.value = rate;
		source.connect(bus);

		const startedAt = context.currentTime;
		let next = 0;
		const check = () => {
			if (mine !== token) return;
			const heard = (clock.now() / 1000 - startedAt) * rate;
			while (mine === token && next < words.length) {
				const word = words[next] as (typeof words)[number];
				if (heard + EPSILON < word.start) break;
				next++;
				handlers.boundary(word.charIndex);
			}
		};

		source.onended = () => {
			if (mine !== token || playing?.source !== source) return;
			stopPlaying();
			setActive(false);
			handlers.end();
		};

		source.start(startedAt, sliceStart, sliceDuration);
		playing = {
			source,
			untick: clock.onTick(check),
		};
		setActive(true);
		check();
	};

	return {
		speak(job, handlers) {
			stopPlaying();
			const mine = ++token;
			if (failed) {
				giveWay(job, handlers);
				return;
			}
			// Unlock synchronously inside the reader's gesture before awaiting fetch/decode.
			const unlocking = audio.unlock();
			if (loadedValue && audio.context?.state === "running") {
				play(mine, loadedValue, job, handlers);
				return;
			}
			unlocking
				.then(async (unlocked) => {
					if (mine !== token) return;
					if (!unlocked && audio.context) {
						handlers.error("blocked");
						return;
					}
					const loaded = await load();
					if (mine !== token) return;
					play(mine, loaded, job, handlers);
				})
				.catch(() => {
					if (mine !== token) return;
					giveWay(job, handlers);
				});
		},
		cancel() {
			token++;
			stopPlaying();
			setActive(false);
			if (failed) options.fallback?.cancel();
		},
	};
}
