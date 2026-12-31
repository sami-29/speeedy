import { tokenize } from "@speeedy/engine";
import { onSignedInChange } from "../account/signed-in.ts";
import type { AudioCache, Encoded } from "./audio-cache.ts";
import {
	type ClipWord,
	joinClips,
	type Render,
	splitSentence,
} from "./clip.ts";
import type { VoiceAudio } from "./kokoro-speaker.ts";

type Options = {
	audio: VoiceAudio;
	cache: AudioCache;
	voice: string;
	fetcher?: typeof fetch;
	onUsageChange?: () => void;
};

let lastKey: Promise<void> = Promise.resolve();

/** Hashes can finish out of order. Keys come in the order asked, so the sentence being heard is first in line. */
async function keyFor(text: string, voice: string, speed: number) {
	const digest = crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	const before = lastKey;
	lastKey = digest.then(
		() => before,
		() => before,
	);
	await lastKey;
	const hash = await digest;
	return `server|${voice}|${speed}|${btoa(String.fromCharCode(...new Uint8Array(hash)))}`;
}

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

/** The Worker's limit per Account (`MAX_IN_FLIGHT` in worker/src/voice.ts). */
const MAX_SENT = 2;
const RETRY_AFTER_MS = 1000;
/** Each covers one thing: how long a sentence waits to be sent, then how long its request takes. */
const WAIT_MS = 20_000;
/** Longer than the Worker's own 20 seconds, so audio it charges for is not given up on. */
const REQUEST_MS = 25_000;
/** A save that never finishes also blocks IndexedDB reads. After this, the sentence is not there. */
const READ_MS = 2000;
/** A save still going after this is stuck: its sentence, decoded audio and all, is let go. */
const SAVE_MS = 10_000;

type Made = {
	clip: Encoded;
	sound: { samples: Float32Array; sampleRate: number };
	cached: boolean;
};

/**
 * The signed-in Account's sentences. A sentence belongs to the session it was asked for in, and
 * is sent on that session's cookie only: a sign-in, a sign-out or a refused session ends it.
 */
type Session = {
	ended: AbortSignal;
	end: () => void;
	sent: number;
	waiting: (() => void)[];
	/** Sentences being made or saved, so a second reader of one shares its request. Undefined if refused. */
	making: Map<string, Promise<Made | undefined>>;
};

function newSession(): Session {
	const controller = new AbortController();
	return {
		ended: controller.signal,
		end: () => controller.abort(new Error("ended")),
		sent: 0,
		waiting: [],
		making: new Map(),
	};
}

let session = newSession();
let listening = false;

/** Ends `ended`'s session, if it is still the current one. What it was making is let go. */
function endSession(ended: Session) {
	if (ended !== session) return;
	session = newSession();
	ended.end();
}

/** Resolves after `ms`, or when a request ends if `ms` is left out. Rejects if `signal` aborts. */
function pause(from: Session, signal: AbortSignal, ms?: number): Promise<void> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		signal.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
		if (ms === undefined) from.waiting.push(resolve);
		else setTimeout(resolve, ms);
	});
}

function requestEnded(from: Session) {
	from.sent--;
	const woken = from.waiting;
	from.waiting = [];
	for (const wake of woken) wake();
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
}: Options): Render {
	if (!listening) {
		listening = true;
		onSignedInChange(() => endSession(session));
	}

	async function decode(clip: Encoded) {
		const buffer = await audio.context?.decodeAudioData?.(clip.audio.slice(0));
		if (!buffer?.sampleRate) throw new Error("No audio");
		return {
			samples: buffer.getChannelData(0),
			sampleRate: buffer.sampleRate,
		};
	}

	async function kept(key: string): Promise<Made | undefined> {
		const clip = await Promise.race([
			cache.getEncoded(key),
			new Promise<undefined>((resolve) => setTimeout(resolve, READ_MS)),
		]);
		return clip && { clip, sound: await decode(clip), cached: true };
	}

	/** Undefined if another tab or device, or this one before a reload, holds both places. */
	async function send(
		from: Session,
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
			endSession(from);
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
		from: Session,
		key: string,
		text: string,
		speed: number,
	): Promise<Made | undefined> {
		let saving: Promise<void> | undefined;
		from.sent++;
		try {
			let clip: Encoded | undefined;
			try {
				// The request it waited for may have been for this sentence.
				const landed = await kept(key);
				if (landed) return landed;
				clip = await send(from, text, speed);
			} finally {
				requestEnded(from);
			}
			if (!clip) return undefined;
			const sound = await decode(clip);
			// The reader does not wait for the save, and a failed one costs only a later replay.
			saving = cache.put(key, clip).catch(() => {});
			return { clip, sound, cached: false };
		} finally {
			const forget = () => from.making.delete(key);
			// Once only: a sentence asked again after a stuck save is a new entry under the same key.
			if (saving)
				void Promise.race([
					saving,
					new Promise((resolve) => setTimeout(resolve, SAVE_MS)),
				]).then(forget);
			else forget();
		}
	}

	async function request(
		from: Session,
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
				if (from.sent >= MAX_SENT) {
					await pause(from, unsent);
					continue;
				}
				made = make(from, key, text, speed);
				from.making.set(key, made);
			}
			const result = await made;
			if (result) return result;
			await pause(from, unsent, RETRY_AFTER_MS);
		}
	}

	/** All of a sentence, both halves of a long one too, goes out in the session it was asked in. */
	async function speak(
		from: Session,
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
				const first = await speak(from, head.trimEnd(), speed, signal);
				const second = await speak(from, tail, speed, signal);
				return {
					...joinClips(first, second, head.length),
					cached: first.cached && second.cached,
				};
			}
			if (text.length > 500) throw new Error("Word too long");
		}
		const key = await keyFor(text, voice, speed);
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
		speak(session, text, speed, signal);
	return render;
}
