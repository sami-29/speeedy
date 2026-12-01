import { createAudioClock } from "@speeedy/engine";
import { describe, expect, it, vi } from "vitest";
import { createAudioSystem } from "../src/lib/audio/system.ts";
import type {
	Speaker,
	SpeakHandlers,
} from "../src/lib/reader/listen/speaker.ts";
import type { SampleTimingsFile } from "../src/lib/voice/sample-audio.ts";
import { createSampleSpeaker } from "../src/lib/voice/sample-speaker.ts";
import { fakeContexts } from "./fake-audio.ts";
import { fakeScheduler } from "./fake-kokoro.ts";

const TIMINGS: SampleTimingsFile = {
	version: 1,
	sampleId: "welcome",
	voice: "af_heart",
	speed: 1,
	seconds: 4.0,
	sentences: [
		{
			text: "Welcome to Speeedy",
			start: 0.0,
			end: 1.5,
			words: [
				[0, 0.0, 0.5],
				[8, 0.5, 0.9],
				[11, 0.9, 1.5],
			],
		},
		{
			text: "This is a sample.",
			start: 1.7,
			end: 3.5,
			words: [
				[0, 0.0, 0.4],
				[5, 0.4, 0.8],
				[8, 0.8, 1.1],
				[10, 1.1, 1.8],
			],
		},
	],
};

function makeHarness(options: { failFetch?: boolean } = {}) {
	const contexts = fakeContexts();
	const audio = createAudioSystem({
		createContext: () => {
			const ctx = contexts.create();
			ctx.outputLatency = 0;
			return ctx;
		},
	});
	const scheduler = fakeScheduler();
	const clock = createAudioClock(() => audio.context, scheduler.options);
	const requests: string[] = [];

	const fakeFetch: typeof globalThis.fetch = async (input) => {
		const url = typeof input === "string" ? input : input.toString();
		requests.push(url);
		if (options.failFetch) {
			return new Response("Not found", { status: 404 });
		}
		if (url.endsWith(".json")) {
			return new Response(JSON.stringify(TIMINGS), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}
		if (url.endsWith(".m4a")) {
			return new Response(new Uint8Array(128).fill(7), {
				status: 200,
				headers: { "Content-Type": "audio/mp4" },
			});
		}
		return new Response("Unexpected", { status: 404 });
	};

	const flush = async () => {
		for (let i = 0; i < 10; i++) await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	};

	return { contexts, audio, clock, scheduler, requests, fakeFetch, flush };
}

function makeHandlers() {
	const events: string[] = [];
	const boundaries: number[] = [];
	const handlers: SpeakHandlers = {
		start: () => events.push("start"),
		boundary: (charIndex) => boundaries.push(charIndex),
		end: () => events.push("end"),
		error: (kind) => events.push(`error:${kind}`),
	};
	return { events, boundaries, handlers };
}

describe("createSampleSpeaker", () => {
	it("fetches static audio and timings once, never calls /api/voice, and emits word boundaries", async () => {
		const { contexts, audio, clock, scheduler, requests, fakeFetch, flush } =
			makeHarness();
		const speaker = createSampleSpeaker({
			sampleId: "welcome",
			voiceId: "af_heart",
			audio,
			clock,
			fetch: fakeFetch,
		});

		const first = makeHandlers();
		speaker.speak(
			{
				text: "Welcome to Speeedy",
				sentence: { text: "Welcome to Speeedy", at: 0 },
				rate: 1,
			},
			first.handlers,
		);
		await flush();

		expect(requests).toEqual([
			"/sample-audio/welcome.af_heart.json",
			"/sample-audio/welcome.af_heart.m4a",
		]);
		expect(requests.some((url) => url.includes("/api/voice"))).toBe(false);
		expect(first.events).toEqual(["start"]);
		expect(first.boundaries).toEqual([0]);

		const ctx = contexts.last;
		const source = ctx.sources.at(-1);
		expect(source?.startOffset).toBeCloseTo(0, 3);
		expect(source?.startDuration).toBeCloseTo(1.5, 3);

		// Advance the audio clock through the remaining words.
		ctx.currentTime = 0.6;
		scheduler.frame();
		expect(first.boundaries).toEqual([0, 8]);

		ctx.currentTime = 1.0;
		scheduler.frame();
		expect(first.boundaries).toEqual([0, 8, 11]);

		source?.end();
		expect(first.events).toEqual(["start", "end"]);

		// Second sentence reuses the cached static audio without refetching.
		const second = makeHandlers();
		speaker.speak(
			{
				text: "This is a sample.",
				sentence: { text: "This is a sample.", at: 0 },
				rate: 1,
			},
			second.handlers,
		);
		await flush();

		expect(requests).toHaveLength(2);
		expect(second.events).toEqual(["start"]);
		expect(ctx.sources.at(-1)?.startOffset).toBeCloseTo(1.7, 3);
	});

	it("resumes mid-sentence from the word's timestamp and scales word timing with playback rate", async () => {
		const { contexts, audio, clock, scheduler, fakeFetch, flush } =
			makeHarness();
		const speaker = createSampleSpeaker({
			sampleId: "welcome",
			voiceId: "af_heart",
			audio,
			clock,
			fetch: fakeFetch,
		});

		const h = makeHandlers();
		speaker.speak(
			{
				text: "a sample.",
				sentence: { text: "This is a sample.", at: 8 },
				rate: 1.5,
			},
			h.handlers,
		);
		await flush();

		const ctx = contexts.last;
		const source = ctx.sources.at(-1);
		// Sentence starts at 1.7s, word "a" at offset 8 starts at +0.8s -> 2.5s.
		expect(source?.startOffset).toBeCloseTo(2.5, 3);
		expect(source?.playbackRate.value).toBe(1.5);
		expect(h.boundaries).toEqual([0]);

		// Next word "sample." is 0.3s after "a" in audio time -> 0.2s wall time at 1.5x.
		ctx.currentTime = 0.21;
		scheduler.frame();
		expect(h.boundaries).toEqual([0, 2]);
	});

	it("falls back to the browser speaker if static audio cannot be loaded", async () => {
		const { audio, clock, fakeFetch, flush } = makeHarness({ failFetch: true });
		const fallbackSpeak = vi.fn();
		const fallback: Speaker = {
			speak: fallbackSpeak,
			cancel: vi.fn(),
		};
		const onFallback = vi.fn();
		const speaker = createSampleSpeaker({
			sampleId: "welcome",
			voiceId: "af_heart",
			audio,
			clock,
			fetch: fakeFetch,
			fallback,
			onFallback,
		});

		const h = makeHandlers();
		speaker.speak(
			{
				text: "Welcome to Speeedy",
				sentence: { text: "Welcome to Speeedy", at: 0 },
				rate: 1,
			},
			h.handlers,
		);
		await flush();

		expect(onFallback).toHaveBeenCalledTimes(1);
		expect(fallbackSpeak).toHaveBeenCalledTimes(1);
	});
});
