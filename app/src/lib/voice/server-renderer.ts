import { tokenize } from "@speeedy/engine";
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
let sent = 0;
let waiting: (() => void)[] = [];

type Made = {
	clip: Encoded;
	sound: { samples: Float32Array; sampleRate: number };
	cached: boolean;
};
/**
 * Sentences being made or saved, so a second reader of one shares its request. One whose save
 * never finishes stays here. Undefined if refused.
 */
const making = new Map<string, Promise<Made | undefined>>();

/** Resolves after `ms`, or when a request ends if `ms` is left out. Rejects if `signal` aborts. */
function pause(signal: AbortSignal, ms?: number): Promise<void> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		signal.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
		if (ms === undefined) waiting.push(resolve);
		else setTimeout(resolve, ms);
	});
}

function requestEnded() {
	sent--;
	const woken = waiting;
	waiting = [];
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
		text: string,
		speed: number,
	): Promise<Encoded | undefined> {
		const response = await fetcher("/api/voice/speak", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text, voice, speed }),
			signal: AbortSignal.timeout(REQUEST_MS),
		});
		if (response.status === 401 || response.status === 403)
			throw new Error("ended");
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
		key: string,
		text: string,
		speed: number,
	): Promise<Made | undefined> {
		let saving: Promise<void> | undefined;
		sent++;
		try {
			let clip: Encoded | undefined;
			try {
				// The request it waited for may have been for this sentence.
				const landed = await kept(key);
				if (landed) return landed;
				clip = await send(text, speed);
			} finally {
				requestEnded();
			}
			if (!clip) return undefined;
			const sound = await decode(clip);
			// The reader does not wait for the save, and a failed one costs only a later replay.
			saving = cache.put(key, clip).catch(() => {});
			return { clip, sound, cached: false };
		} finally {
			if (saving) void saving.then(() => making.delete(key));
			else making.delete(key);
		}
	}

	async function request(
		key: string,
		text: string,
		speed: number,
		signal?: AbortSignal,
	): Promise<Made> {
		signal?.throwIfAborted();
		if (globalThis.navigator?.onLine === false) throw new Error("offline");
		const timeout = AbortSignal.timeout(WAIT_MS);
		const unsent = signal ? AbortSignal.any([signal, timeout]) : timeout;
		for (;;) {
			let made = making.get(key);
			if (!made) {
				if (sent >= MAX_SENT) {
					await pause(unsent);
					continue;
				}
				made = make(key, text, speed);
				making.set(key, made);
			}
			const result = await made;
			if (result) return result;
			await pause(unsent, RETRY_AFTER_MS);
		}
	}

	const render: Render = async (text, speed, signal) => {
		signal?.throwIfAborted();
		if (text.length > 400) {
			const halves = splitSentence(text);
			if (halves) {
				const [head, tail] = halves;
				const first = await render(head.trimEnd(), speed, signal);
				const second = await render(tail, speed, signal);
				return {
					...joinClips(first, second, head.length),
					cached: first.cached && second.cached,
				};
			}
			if (text.length > 500) throw new Error("Word too long");
		}
		const key = await keyFor(text, voice, speed);
		const { clip, sound, cached } =
			(making.has(key) ? undefined : await kept(key)) ??
			(await request(key, text, speed, signal));
		return {
			...sound,
			words: clip.words,
			cached,
			ms: 0,
		};
	};
	return render;
}
