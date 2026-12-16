import { expect, it, vi } from "vitest";
import { memoryAudioCache } from "../src/lib/voice/audio-cache.ts";
import { createServerRenderer } from "../src/lib/voice/server-renderer.ts";
import { fakeVoiceAudio } from "./fake-kokoro.ts";

function reply(
	timings = [
		[0, 0, 0.4],
		[4, 0.4, 1],
	],
) {
	return new Response(new Uint8Array([1, 2, 3]), {
		headers: {
			"x-word-timings": JSON.stringify(timings),
			"content-type": "audio/mp4",
		},
	});
}

it("posts the chosen voice and speed, then replays under the same byte cap as Device Voices", async () => {
	const sound = fakeVoiceAudio();
	await sound.audio.unlock();
	sound.context.decodeAudio = () => sound.context.createBuffer(1, 10, 10);
	const cache = memoryAudioCache({ cap: 40 });
	await cache.put("device", {
		samples: new Float32Array(10),
		sampleRate: 10,
		words: [],
	});
	const fetcher = vi.fn<typeof fetch>(async () => reply());
	const options = { audio: sound.audio, cache, voice: "af_heart", fetcher };
	const first = await createServerRenderer(options)("One two.", 1.2);
	expect(fetcher).toHaveBeenCalledWith(
		"/api/voice/speak",
		expect.objectContaining({
			method: "POST",
			body: JSON.stringify({ text: "One two.", voice: "af_heart", speed: 1.2 }),
		}),
	);
	expect(first.words).toEqual([
		{ offset: 0, start: 0, end: 0.4 },
		{ offset: 4, start: 0.4, end: 1 },
	]);
	expect(await cache.get("device")).toBeUndefined();
	expect(await cache.size()).toBeLessThanOrEqual(40);
	expect((await createServerRenderer(options)("One two.", 1.2)).cached).toBe(
		true,
	);
	expect(fetcher).toHaveBeenCalledTimes(1);
	await createServerRenderer({ ...options, voice: "bf_lily" })("One two.", 1.2);
	await createServerRenderer(options)("One two.", 1);
	expect(fetcher).toHaveBeenCalledTimes(3);
});

it("splits a long sentence at the clause and keeps the second half's word offsets and times", async () => {
	const sound = fakeVoiceAudio();
	await sound.audio.unlock();
	const head = "a".repeat(195) + ",";
	const tail = "b".repeat(220) + ".";
	const sent: string[] = [];
	const render = createServerRenderer({
		audio: sound.audio,
		voice: "bm_lewis",
		cache: memoryAudioCache(),
		fetcher: async (_, init) => {
			sent.push(JSON.parse(String(init?.body)).text);
			return reply([[0, 0, 1]]);
		},
	});
	const clip = await render(head + " " + tail, 1);
	expect(sent).toEqual([head, tail]);
	expect(clip.words).toEqual([
		{ offset: 0, start: 0, end: 1 },
		{ offset: 197, start: 10, end: 11 },
	]);
});

it.each([
	[429, "voice_hours_exhausted", "cap"],
	[403, "plus_required", "ended"],
	[503, "voice_budget_paused", "busy"],
	[504, "voice_timeout", "busy"],
])("maps %s %s to its fallback reason", async (status, error, reason) => {
	const render = createServerRenderer({
		audio: fakeVoiceAudio().audio,
		voice: "bm_lewis",
		cache: memoryAudioCache(),
		fetcher: async () => Response.json({ error }, { status }),
	});
	await expect(render("One two.", 1)).rejects.toMatchObject({
		message: reason,
	});
});

it("refuses invalid Word Timings without caching the bad response", async () => {
	const sound = fakeVoiceAudio();
	await sound.audio.unlock();
	const cache = memoryAudioCache();
	const render = createServerRenderer({
		audio: sound.audio,
		voice: "bf_lily",
		cache,
		fetcher: async () => reply([[0, 1, -1]]),
	});
	await expect(render("One.", 1)).rejects.toThrow();
	expect(await cache.size()).toBe(0);
});
