import { tokenize } from "@speeedy/engine";
import type { AudioCache } from "./audio-cache.ts";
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

async function keyFor(text: string, voice: string, speed: number) {
	const hash = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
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

/** Keep the AAC in the shared store. decodeAudioData takes ownership of its input. */
export function createServerRenderer({
	audio,
	cache,
	voice,
	fetcher = fetch,
	onUsageChange,
}: Options): Render {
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
		const kept = await cache.getEncoded(key);
		let clip = kept;
		if (!clip) {
			signal?.throwIfAborted();
			if (globalThis.navigator?.onLine === false) throw new Error("offline");
			const timeout = AbortSignal.timeout(20_000);
			const response = await fetcher("/api/voice/speak", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ text, voice, speed }),
				signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			});
			if (response.status === 401 || response.status === 403)
				throw new Error("ended");
			if (
				response.status === 429 &&
				(await response.json()).error === "voice_hours_exhausted"
			) {
				onUsageChange?.();
				throw new Error("cap");
			}
			if (!response.ok) throw new Error("busy");
			onUsageChange?.();
			clip = {
				audio: await response.arrayBuffer(),
				words: wordTimings(response.headers.get("x-word-timings"), text),
			};
		}
		const buffer = await audio.context?.decodeAudioData?.(clip.audio.slice(0));
		if (!buffer?.sampleRate) throw new Error("No audio");
		if (!kept) await cache.put(key, clip);
		return {
			samples: buffer.getChannelData(0),
			sampleRate: buffer.sampleRate,
			words: clip.words,
			cached: Boolean(kept),
			ms: 0,
		};
	};
	return render;
}
