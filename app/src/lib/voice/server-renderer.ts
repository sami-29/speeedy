import { tokenize } from "@speeedy/engine";
import type { AudioCache, Encoded } from "./audio-cache.ts";
import {
	type ClipWord,
	joinClips,
	type Render,
	splitSentence,
} from "./clip.ts";
import type { VoiceAudio } from "./kokoro-speaker.ts";
import {
	createLimiter,
	type Limiter,
	type Session,
	sleep,
} from "./request-limiter.ts";

type Options = {
	audio: VoiceAudio;
	cache: AudioCache;
	voice: string;
	fetcher?: typeof fetch;
	onUsageChange?: () => void;
	/** The Account's places and sessions. Renderers share one unless a test brings its own. */
	limiter?: Limiter<Made | undefined>;
};

function wordTimings(header: string | null, text: string): ClipWord[] {
	const times: unknown = JSON.parse(header ?? "null");
	const tokens = tokenize(text);
	if (!Array.isArray(times) || !times.length || times.length !== tokens.length)
		throw new Error("Missing timings");
	let previous = 0;
	return times.map(([offset, start, end], index) => {
		if (
			offset !== tokens[index]?.start ||
			!Number.isFinite(start) ||
			!Number.isFinite(end) ||
			start < previous ||
			end < start
		)
			throw new Error("Invalid timings");
		previous = start;
		return { offset, start, end };
	});
}

const RETRY_AFTER_MS = 1000;
/**
 * Each covers one thing: how long a sentence waits to be sent, then how long its request takes.
 * Together, the longest silence before a Device Voice takes over is about 45 s.
 */
const WAIT_MS = 20_000;
/** Longer than the Worker's own 20 seconds, so audio it charges for is not given up on. */
const REQUEST_MS = 25_000;
/** A save that never finishes also blocks IndexedDB reads. After this, the sentence is not there. */
const READ_MS = 2000;
/** A save still going after this is stuck: its sentence, decoded audio and all, is let go. */
const SAVE_MS = 10_000;

/** A sentence made or read back. Undefined in `making` if the Worker refused it. */
type Made = {
	clip: Encoded;
	sound: { samples: Float32Array; sampleRate: number };
	cached: boolean;
};

type From = Session<Made | undefined>;

const TIMED_OUT = Symbol("timed out");

/** `work`, or `TIMED_OUT` if it takes longer than `ms`. The timer does not outlive the race. */
async function within<T>(
	work: Promise<T>,
	ms: number,
): Promise<T | typeof TIMED_OUT> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<typeof TIMED_OUT>((resolve) => {
				timer = setTimeout(() => resolve(TIMED_OUT), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

let shared: Limiter<Made | undefined> | undefined;

/** Made on first use: it listens for sign-in changes. */
function sharedLimiter() {
	shared ??= createLimiter();
	return shared;
}

/**
 * Keep the AAC in the shared store. decodeAudioData takes ownership of its input.
 *
 * `signal` only stops a sentence that has not been sent. The voice server finishes a sentence
 * whether or not anyone waits, and until then it counts against the Account's two requests and
 * its Voice Hours. So a sentence a seek leaves behind is let finish and kept, and the next one
 * waits for it.
 */
export function createServerRenderer({
	audio,
	cache,
	voice,
	fetcher = fetch,
	onUsageChange,
	limiter = sharedLimiter(),
}: Options): Render {
	/** Hashes can finish out of order. Keys come in the order asked, so the sentence being heard is first in line. */
	async function keyFor(text: string, speed: number) {
		const hash = await limiter.inOrder(
			crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
		);
		return `server|${voice}|${speed}|${btoa(String.fromCharCode(...new Uint8Array(hash)))}`;
	}

	async function decode(clip: Encoded) {
		const buffer = await audio.context?.decodeAudioData?.(clip.audio.slice(0));
		if (!buffer?.sampleRate) throw new Error("No audio");
		return {
			samples: buffer.getChannelData(0),
			sampleRate: buffer.sampleRate,
		};
	}

	/**
	 * A read that gave up and has not landed since. Reads wait behind a stuck save, so until this
	 * one lands every sentence is asked for without one: otherwise each would wait for two reads
	 * to give up, the second while holding a place.
	 */
	let stuckRead: Promise<unknown> | undefined;

	async function kept(key: string): Promise<Made | undefined> {
		if (stuckRead) return undefined;
		const reading = cache.getEncoded(key);
		const clip = await within(reading, READ_MS);
		if (clip === TIMED_OUT) {
			if (!stuckRead) {
				stuckRead = reading;
				const landed = () => {
					if (stuckRead === reading) stuckRead = undefined;
				};
				reading.then(landed, landed);
			}
			return undefined;
		}
		return clip && { clip, sound: await decode(clip), cached: true };
	}

	/** Undefined if another tab or device, or this one before a reload, holds both places. */
	async function send(
		from: From,
		text: string,
		speed: number,
	): Promise<Encoded | undefined> {
		// The saved audio was read since the sentence was asked for: the session may be over.
		from.ended.throwIfAborted();
		const response = await fetcher("/api/voice/speak", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text, voice, speed }),
			signal: AbortSignal.timeout(REQUEST_MS),
		});
		if (response.status === 401 || response.status === 403) {
			// The next session's cookie must not carry what is waiting.
			limiter.end(from);
			throw new Error("ended");
		}
		if (response.status === 429) {
			const { error } = await response.json();
			if (error === "voice_hours_exhausted") {
				onUsageChange?.();
				throw new Error("cap");
			}
			if (error === "too_many_in_flight") return undefined;
		}
		if (!response.ok) throw new Error("busy");
		onUsageChange?.();
		return {
			audio: await response.arrayBuffer(),
			words: wordTimings(response.headers.get("x-word-timings"), text),
		};
	}

	async function make(
		from: From,
		key: string,
		text: string,
		speed: number,
	): Promise<Made | undefined> {
		let saving: Promise<void> | undefined;
		let refused = false;
		from.take();
		try {
			let clip: Encoded | undefined;
			try {
				// The request it waited for may have been for this sentence.
				const landed = await kept(key);
				if (landed) return landed;
				clip = await send(from, text, speed);
				refused = !clip;
			} finally {
				// Refused: the place is another tab's for now, and a sentence woken at once would be
				// refused too. It is given back when this one tries again.
				if (refused) setTimeout(() => from.release(), RETRY_AFTER_MS);
				else from.release();
			}
			if (!clip) return undefined;
			const sound = await decode(clip);
			// The reader does not wait for the save, and a failed one costs only a later replay.
			saving = cache.put(key, clip).catch(() => {});
			return { clip, sound, cached: false };
		} finally {
			const forget = () => from.making.delete(key);
			// Once only: a sentence asked again after a stuck save is a new entry under the same key.
			if (saving) void within(saving, SAVE_MS).then(forget);
			else forget();
		}
	}

	async function request(
		from: From,
		key: string,
		text: string,
		speed: number,
		signal?: AbortSignal,
	): Promise<Made> {
		signal?.throwIfAborted();
		if (globalThis.navigator?.onLine === false) throw new Error("offline");
		const timeout = AbortSignal.timeout(WAIT_MS);
		const unsent = AbortSignal.any(
			signal ? [from.ended, signal, timeout] : [from.ended, timeout],
		);
		for (;;) {
			unsent.throwIfAborted();
			let made = from.making.get(key);
			if (!made) {
				if (from.full) {
					await from.untilFreed(unsent);
					continue;
				}
				made = make(from, key, text, speed);
				from.making.set(key, made);
			}
			const result = await made;
			if (result) return result;
			await sleep(RETRY_AFTER_MS, unsent);
		}
	}

	/** All of a sentence, both halves of a long one too, goes out in the session it was asked in. */
	async function speak(
		from: From,
		text: string,
		speed: number,
		signal?: AbortSignal,
	): ReturnType<Render> {
		signal?.throwIfAborted();
		from.ended.throwIfAborted();
		if (text.length > 400) {
			const halves = splitSentence(text);
			if (halves) {
				const [head, tail] = halves;
				// Both halves get in line together, ahead of the sentences after this one, and wait
				// for their places at the same time. One failing stops the other, if it is not sent.
				const failed = new AbortController();
				const halfSignal = signal
					? AbortSignal.any([signal, failed.signal])
					: failed.signal;
				try {
					const [first, second] = await Promise.all([
						speak(from, head.trimEnd(), speed, halfSignal),
						speak(from, tail, speed, halfSignal),
					]);
					return {
						...joinClips(first, second, head.length),
						cached: first.cached && second.cached,
					};
				} catch (error) {
					failed.abort();
					throw error;
				}
			}
			if (text.length > 500) throw new Error("Word too long");
		}
		const key = await keyFor(text, speed);
		const { clip, sound, cached } =
			(from.making.has(key) ? undefined : await kept(key)) ??
			(await request(from, key, text, speed, signal));
		return {
			...sound,
			words: clip.words,
			cached,
			ms: 0,
		};
	}

	const render: Render = (text, speed, signal) =>
		speak(limiter.session, text, speed, signal);
	return render;
}
