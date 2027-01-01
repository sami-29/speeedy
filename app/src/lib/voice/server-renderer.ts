import { tokenize } from "@speeedy/engine";
import type { AudioCache, Encoded } from "./audio-cache.ts";
import {
	type ClipWord,
	joinClips,
	type Render,
	splitSentence,
} from "./clip.ts";
import { createInOrder } from "./in-order.ts";
import type { VoiceAudio } from "./kokoro-speaker.ts";
import {
	createLimiter,
	type Limiter,
	type SignInRequests,
} from "./request-limiter.ts";
import { TIMED_OUT, within } from "./within.ts";

type Options = {
	audio: VoiceAudio;
	cache: AudioCache;
	voice: string;
	fetcher?: typeof fetch;
	onUsageChange?: () => void;
	/**
	 * The Account signed in, as far as this page knows, read when each sentence is asked for.
	 * The Worker refuses the sentence if its cookie is another Account's. Undefined: not known.
	 */
	account?: () => string | undefined;
	/** The Account's places and Sign-ins. Renderers share one unless a test brings its own. */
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
/** Without a retry-after of its own, how long a Worker that asked for a rest gets one. */
const REST_MS = 60_000;

/** A sentence made or read back. Undefined in `making` if the Worker refused it. */
type Made = {
	clip: Encoded;
	sound: { samples: Float32Array; sampleRate: number };
	cached: boolean;
};

type Requests = SignInRequests<Made | undefined>;

/** How a sentence was asked for. Both halves of a long one share it, but for their turns. */
type Asked = {
	/** Lower goes first for a place: the order sentences were asked in. */
	turn: number;
	/** How far the turn after this one is: a long sentence's second half goes halfway there. */
	room: number;
	/** Keeps the audio, unless the saved audio was cleared since it was asked for. */
	save: ReturnType<AudioCache["saver"]>;
	/** The Account it was asked under, if the page knew. */
	account: string | undefined;
	speed: number;
};

/** One sentence, or one half of a long one, as it is sent. */
type Sentence = Asked & { key: string; text: string };

let shared: Limiter<Made | undefined> | undefined;

/** Made on first use: it listens for sign-in changes. */
function sharedLimiter() {
	shared ??= createLimiter();
	return shared;
}

/** Shared by every renderer, as their places are. */
const hashedInOrder = createInOrder();
let turns = 0;

/** A Worker that said to wait sees no request until then. */
function rested(requests: Requests) {
	if (Date.now() < requests.restingUntil) throw new Error("busy");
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
	account,
	limiter = sharedLimiter(),
}: Options): Render {
	/** Hashes can finish out of order. Keys come in the order asked, so the sentence being heard is first in line. */
	async function keyFor(text: string, speed: number) {
		const hash = await hashedInOrder(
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
		requests: Requests,
		{ text, speed, account }: Sentence,
	): Promise<Encoded | undefined> {
		// The saved audio was read since the sentence was asked for: the Sign-in may be over, or
		// the Worker may have asked for a rest meanwhile.
		requests.ended.throwIfAborted();
		rested(requests);
		const response = await fetcher("/api/voice/speak", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text, voice, speed, account }),
			signal: AbortSignal.timeout(REQUEST_MS),
		});
		if (
			response.status === 401 ||
			response.status === 403 ||
			response.status === 409
		) {
			// Signed out, or the cookie is another Account's: the next Sign-in's cookie must not
			// carry what is waiting.
			limiter.end(requests);
			throw new Error("ended");
		}
		if (response.status === 429) {
			const { error } = await response.json();
			if (error === "voice_hours_exhausted") {
				onUsageChange?.();
				throw new Error("cap");
			}
			if (error === "too_many_in_flight") return undefined;
			const wait = response.headers.get("retry-after");
			if (wait !== null) {
				// Too many timeouts or calls: no request until the Worker's time is up, so a
				// Device Voice reads on without one for each sentence.
				const seconds = Number(wait);
				requests.restingUntil =
					Date.now() +
					(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : REST_MS);
			}
		}
		if (!response.ok) throw new Error("busy");
		onUsageChange?.();
		return {
			audio: await response.arrayBuffer(),
			words: wordTimings(response.headers.get("x-word-timings"), text),
		};
	}

	/**
	 * Makes `sentence` in the place its caller holds, and gives the place up. Once every one of
	 * `readers` has left, it is not sent.
	 */
	async function make(
		requests: Requests,
		sentence: Sentence,
		readers: readonly AbortSignal[],
	): Promise<Made | undefined> {
		let saving: Promise<void> | undefined;
		let refused = false;
		try {
			let clip: Encoded | undefined;
			try {
				// The request it waited for may have been for this sentence.
				const landed = await kept(sentence.key);
				if (landed) return landed;
				if (readers.every((reader) => reader.aborted))
					readers[0]?.throwIfAborted();
				clip = await send(requests, sentence);
				refused = !clip;
			} finally {
				// Refused: the places are another tab's for now, and a sentence sent at once would
				// be refused too. After a second they go out in the order sentences were asked:
				// this one, back in line at once, before any asked after it (spec c1).
				if (refused) requests.pause(RETRY_AFTER_MS);
				requests.release();
			}
			if (!clip) return undefined;
			const sound = await decode(clip);
			// The reader does not wait for the save, and a failed one costs only a later replay.
			saving = sentence.save(sentence.key, clip).catch(() => {});
			return { clip, sound, cached: false };
		} finally {
			const forget = () => requests.making.delete(sentence.key);
			// Once only: a sentence asked again after a stuck save is a new entry under the same key.
			if (saving) void within(saving, SAVE_MS).then(forget);
			else forget();
		}
	}

	async function request(
		requests: Requests,
		sentence: Sentence,
		signal?: AbortSignal,
	): Promise<Made> {
		signal?.throwIfAborted();
		if (globalThis.navigator?.onLine === false) throw new Error("offline");
		rested(requests);
		const timeout = AbortSignal.timeout(WAIT_MS);
		const unsent = AbortSignal.any(
			signal ? [requests.ended, signal, timeout] : [requests.ended, timeout],
		);
		for (;;) {
			unsent.throwIfAborted();
			let making = requests.making.get(sentence.key);
			if (!making) {
				await requests.take(sentence.turn, unsent);
				// Given a place just as it stopped waiting, or another reader of this sentence
				// started it meanwhile: the place goes on to the next in line.
				making = unsent.aborted ? undefined : requests.making.get(sentence.key);
				if (unsent.aborted || making) requests.release();
				unsent.throwIfAborted();
				if (!making) {
					const readers: AbortSignal[] = [];
					making = { readers, made: make(requests, sentence, readers) };
					requests.making.set(sentence.key, making);
				}
			}
			making.readers.push(unsent);
			// Declined on purpose (review of tickets 120-123, spec a1 and a2): a sentence that
			// joins another reader's request keeps its own 20 s wait running and shares that
			// request's outcome, even when it joined late. A request of its own would charge
			// the Account twice for one sentence.
			const result = await making.made;
			if (result) return result;
		}
	}

	/** All of a sentence, both halves of a long one too, goes out under the Sign-in it was asked under. */
	async function speak(
		requests: Requests,
		asked: Asked,
		text: string,
		signal?: AbortSignal,
	): ReturnType<Render> {
		signal?.throwIfAborted();
		requests.ended.throwIfAborted();
		if (text.length > 400) {
			const halves = splitSentence(text);
			if (halves) {
				const [head, tail] = halves;
				// Both halves get in line together, ahead of the sentences after this one, and wait
				// for their places at the same time. One failing stops the other, if it is not sent.
				const failed = new AbortController();
				const room = asked.room / 2;
				const first = { ...asked, room };
				const second = { ...first, turn: asked.turn + room };
				const halfSignal = signal
					? AbortSignal.any([signal, failed.signal])
					: failed.signal;
				try {
					const [start, end] = await Promise.all([
						speak(requests, first, head.trimEnd(), halfSignal),
						speak(requests, second, tail, halfSignal),
					]);
					return {
						...joinClips(start, end, head.length),
						cached: start.cached && end.cached,
					};
				} catch (error) {
					failed.abort();
					throw error;
				}
			}
			if (text.length > 500) throw new Error("Word too long");
		}
		const key = await keyFor(text, asked.speed);
		const { clip, sound, cached } =
			(requests.making.has(key) ? undefined : await kept(key)) ??
			(await request(requests, { ...asked, key, text }, signal));
		return {
			...sound,
			words: clip.words,
			cached,
			ms: 0,
		};
	}

	const render: Render = (text, speed, signal) =>
		speak(
			limiter.current,
			{
				turn: ++turns,
				room: 1,
				save: cache.saver(),
				account: account?.(),
				speed,
			},
			text,
			signal,
		);
	return render;
}
