import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signedInChanged } from "../src/lib/account/signed-in.ts";
import {
	type AudioCache,
	memoryAudioCache,
} from "../src/lib/voice/audio-cache.ts";
import { createLimiter } from "../src/lib/voice/request-limiter.ts";
import { createSentenceQueue } from "../src/lib/voice/sentence-queue.ts";
import { createServerRenderer } from "../src/lib/voice/server-renderer.ts";
import { fakeVoiceAudio } from "./fake-kokoro.ts";

/** Each sentence's text is its own key, at once: a real hash finishes in real time. */
const textAsKey = async (_: unknown, data: BufferSource) =>
	new Uint8Array(data as Uint8Array).slice().buffer;

/**
 * Every test runs on a fake clock, so none waits on real time and a busy machine cannot slow one
 * past its timeout. Vitest's fake clock does not cover AbortSignal.timeout.
 */
beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(crypto.subtle, "digest").mockImplementation(textAsKey);
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
		const controller = new AbortController();
		setTimeout(
			() => controller.abort(new DOMException("Timed out", "TimeoutError")),
			ms,
		);
		return controller.signal;
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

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
	await cache.saver()("device", {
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

/** A Worker that refuses a third request while two are being made, whoever stopped waiting. */
function cappedWorker(occupied: number) {
	const sent: string[] = [];
	const statuses: number[] = [];
	const finish: ((status: number) => void)[] = [];
	let inFlight = occupied;
	const answers: (() => Response)[] = [];
	const bodies: unknown[] = [];
	const fetcher: typeof fetch = async (_, init) => {
		bodies.push(JSON.parse(String(init?.body)));
		sent.push(JSON.parse(String(init?.body)).text);
		const answer = answers.shift();
		if (answer) {
			const response = answer();
			statuses.push(response.status);
			return response;
		}
		if (inFlight >= 2) {
			statuses.push(429);
			return Response.json({ error: "too_many_in_flight" }, { status: 429 });
		}
		inFlight++;
		const made = new Promise<number>((resolve) => finish.push(resolve)).then(
			(status) => {
				inFlight--;
				return status;
			},
		);
		const status = await new Promise<number>((resolve, reject) => {
			init?.signal?.addEventListener("abort", () =>
				reject(init.signal?.reason),
			);
			void made.then(resolve);
		});
		statuses.push(status);
		return status === 200
			? reply([[0, 0, 1]])
			: Response.json({ error: "signed_out" }, { status });
	};
	return {
		sent,
		statuses,
		fetcher,
		/** Ends the oldest request, or the one `at` places after it. */
		finish: (at = 0) => finish.splice(at, 1)[0]?.(200),
		/** Ends the oldest request as the Worker answers a session that has run out. */
		expire: () => finish.shift()?.(401),
		/** Another tab's request ends. */
		vacate: () => void inFlight--,
		/** The next answers, in place of the usual ones. */
		answers,
		bodies,
	};
}

/**
 * Each reader has its own places, so a failed test cannot keep the next one's. `occupied` places
 * are held by another tab.
 */
async function cappedReader({
	cache = memoryAudioCache(),
	occupied = 0,
	account,
}: {
	cache?: AudioCache;
	occupied?: number;
	account?: () => string | undefined;
} = {}) {
	const sound = fakeVoiceAudio();
	await sound.audio.unlock();
	const worker = cappedWorker(occupied);
	const render = createServerRenderer({
		audio: sound.audio,
		voice: "af_heart",
		cache,
		fetcher: worker.fetcher,
		limiter: createLimiter(),
		...(account ? { account } : {}),
	});
	return {
		worker,
		render,
		queue: createSentenceQueue(render),
		signedInChanged,
	};
}

it("waits for the sentences a seek left behind instead of being refused", async () => {
	const { worker, queue } = await cappedReader();
	queue.prepare("One.", ["Two."], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Two."]));

	// Seeks pile up; only the last one is still wanted when a request ends.
	queue.prepare("Five.", ["Six."], 1).catch(() => {});
	const heard = queue.prepare("Nine.", ["Ten."], 1);
	await vi.advanceTimersByTimeAsync(20);
	expect(worker.sent).toEqual(["One.", "Two."]);

	worker.finish();
	await vi.waitFor(() => expect(worker.sent.at(-1)).toBe("Nine."));
	worker.finish();
	await vi.waitFor(() => expect(worker.sent.at(-1)).toBe("Ten."));
	worker.finish();
	worker.finish();
	expect((await heard).words).toHaveLength(1);
	await vi.waitFor(() => expect(worker.statuses).toEqual([200, 200, 200, 200]));
});

it("gives the only free place to the sentence being waited for, however slowly it is hashed", async () => {
	const { worker, queue } = await cappedReader();
	queue.prepare("Other.", [], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["Other."]));

	vi.mocked(crypto.subtle.digest).mockImplementationOnce(async (...args) => {
		await new Promise((resolve) => setTimeout(resolve, 20));
		return textAsKey(...args);
	});
	const heard = queue.prepare("One.", ["Two."], 1);
	await vi.advanceTimersByTimeAsync(0);
	// Two is hashed first, but One is the sentence being waited for.
	expect(worker.sent).toEqual(["Other."]);
	await vi.advanceTimersByTimeAsync(20);
	expect(worker.sent).toEqual(["Other.", "One."]);
	worker.finish(1);
	expect((await heard).words).toHaveLength(1);
});

it("keeps the audio of a sentence a seek left behind, so going back costs nothing", async () => {
	const { worker, render, queue } = await cappedReader();
	queue.prepare("One.", [], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One."]));
	queue.cancel();
	worker.finish();
	await vi.waitFor(async () =>
		expect((await render("One.", 1)).cached).toBe(true),
	);
	expect(worker.sent).toEqual(["One."]);
});

it("does not ask twice for a sentence the reader leaves and comes straight back to", async () => {
	const { worker, queue } = await cappedReader();
	queue.prepare("One.", ["Two."], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Two."]));
	queue.prepare("Nine.", [], 1).catch(() => {});
	const heard = queue.prepare("One.", [], 1);
	worker.finish();
	expect((await heard).words).toHaveLength(1);
	expect(worker.sent).toEqual(["One.", "Two."]);
	worker.finish();
});

it("tries again while another tab holds the Account's two requests", async () => {
	const { worker, render } = await cappedReader({ occupied: 2 });
	const clip = render("One.", 1);
	await vi.waitFor(() => expect(worker.statuses).toEqual([429]));
	worker.vacate();
	await vi.advanceTimersByTimeAsync(1000);
	await vi.waitFor(() => expect(worker.sent).toHaveLength(2));
	worker.finish();
	expect((await clip).words).toHaveLength(1);
});

it("gives a sentence its full time once sent, however long it waited to be sent", async () => {
	const { worker, queue } = await cappedReader();
	queue.prepare("One.", ["Two."], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Two."]));
	const heard = queue.prepare("Nine.", [], 1);
	heard.catch(() => {});
	await vi.advanceTimersByTimeAsync(15_000);
	worker.finish();
	worker.finish();
	await vi.waitFor(() => expect(worker.sent.at(-1)).toBe("Nine."));
	await vi.advanceTimersByTimeAsync(8000);
	worker.finish();
	expect((await heard).words).toHaveLength(1);
});

it("gives up on a sentence that could not be sent for 20 seconds", async () => {
	const { worker, render } = await cappedReader({ occupied: 2 });
	let failed: unknown;
	render("One.", 1).catch((error) => {
		failed = error;
	});
	await vi.waitFor(() => expect(worker.statuses).toContain(429));
	await vi.advanceTimersByTimeAsync(19_000);
	expect(failed).toBeUndefined();
	await vi.advanceTimersByTimeAsync(2000);
	expect(failed).toMatchObject({ name: "TimeoutError" });
	const asked = worker.sent.length;
	await vi.advanceTimersByTimeAsync(5000);
	expect(worker.sent).toHaveLength(asked);
});

it("shares a sentence still being made with a reader who comes back to it", async () => {
	const { worker, queue } = await cappedReader();
	queue.prepare("One.", [], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One."]));
	const nine = queue.prepare("Nine.", [], 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Nine."]));
	worker.finish(1);
	await nine;

	const heard = queue.prepare("One.", [], 1);
	await vi.advanceTimersByTimeAsync(20);
	expect(worker.sent).toEqual(["One.", "Nine."]);
	worker.finish();
	expect((await heard).words).toHaveLength(1);
});

it("keeps trying for a reader who came back after the first one left a refused sentence", async () => {
	const { worker, render } = await cappedReader({ occupied: 2 });
	const left = new AbortController();
	const first = render("One.", 1, left.signal);
	first.catch(() => {});
	const second = render("One.", 1);
	second.catch(() => {});
	await vi.waitFor(() => expect(worker.statuses).toContain(429));
	left.abort();
	await expect(first).rejects.toMatchObject({ name: "AbortError" });
	worker.vacate();
	await vi.advanceTimersByTimeAsync(1000);
	worker.finish();
	expect((await second).words).toHaveLength(1);
	expect(worker.statuses.filter((status) => status === 200)).toHaveLength(1);
});

const never = () => new Promise<never>(() => {});

it("plays a sentence whose save never finishes, and frees its place for the next", async () => {
	const { worker, render } = await cappedReader({
		cache: {
			...memoryAudioCache(),
			saver: () => never,
		},
	});
	for (const text of ["Stuck.", "Jammed.", "Next."]) {
		const heard = render(text, 1);
		await vi.waitFor(() => expect(worker.sent.at(-1)).toBe(text));
		worker.finish();
		expect((await heard).words).toHaveLength(1);
	}
	// Paid for but not saved: still not paid for twice.
	expect((await render("Stuck.", 1)).words).toHaveLength(1);
	expect(worker.sent).toEqual(["Stuck.", "Jammed.", "Next."]);
});

it("plays a sentence whose save fails", async () => {
	const { worker, render } = await cappedReader({
		cache: {
			...memoryAudioCache(),
			saver: () => async () => {
				throw new Error("quota");
			},
		},
	});
	const heard = render("Unsaved.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["Unsaved."]));
	worker.finish();
	expect((await heard).words).toHaveLength(1);
});

it("asks for a sentence when the saved audio cannot be read", async () => {
	const getEncoded = vi.fn(never);
	const { worker, render } = await cappedReader({
		cache: {
			...memoryAudioCache(),
			getEncoded,
		},
	});
	const heard = render("Unread.", 1);
	await vi.waitFor(() => expect(getEncoded).toHaveBeenCalledOnce());
	await vi.advanceTimersByTimeAsync(2000);
	expect(worker.sent).toEqual(["Unread."]);
	expect(getEncoded).toHaveBeenCalledOnce();
	worker.finish();
	expect((await heard).words).toHaveLength(1);
});

it("still takes audio the Worker finishes right at its own 20 second limit", async () => {
	const { worker, render } = await cappedReader();
	const heard = render("Late.", 1);
	heard.catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["Late."]));
	await vi.advanceTimersByTimeAsync(21_000);
	worker.finish();
	expect((await heard).words).toHaveLength(1);
});

it("never sends a sentence still waiting for a place when the reader signs out", async () => {
	const { worker, render, signedInChanged } = await cappedReader();
	render("One.", 1).catch(() => {});
	render("Two.", 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Two."]));
	const waiting = render("Three.", 1);
	waiting.catch(() => {});
	await vi.advanceTimersByTimeAsync(20);
	signedInChanged();
	await expect(waiting).rejects.toMatchObject({ message: "ended" });
	worker.finish();
	worker.finish();
	await vi.advanceTimersByTimeAsync(20);
	expect(worker.sent).toEqual(["One.", "Two."]);
});

it("never sends a sentence again between retries once the reader signs out", async () => {
	const { worker, render, signedInChanged } = await cappedReader({
		occupied: 2,
	});
	const retrying = render("One.", 1);
	retrying.catch(() => {});
	await vi.waitFor(() => expect(worker.statuses).toEqual([429]));
	signedInChanged();
	worker.vacate();
	await vi.advanceTimersByTimeAsync(5000);
	await expect(retrying).rejects.toMatchObject({ message: "ended" });
	expect(worker.sent).toEqual(["One."]);
});

it("never sends a sentence that signing out caught while it read the saved audio", async () => {
	const { worker, render, signedInChanged } = await cappedReader({
		cache: {
			...memoryAudioCache(),
			getEncoded: never,
		},
	});
	const reading = render("One.", 1);
	reading.catch(() => {});
	await vi.advanceTimersByTimeAsync(1000);
	signedInChanged();
	await vi.advanceTimersByTimeAsync(5000);
	await expect(reading).rejects.toMatchObject({ message: "ended" });
	expect(worker.sent).toEqual([]);
});

it("never sends the sentences waiting behind a request the Worker answers as signed out", async () => {
	const { worker, render } = await cappedReader();
	const first = render("One.", 1);
	first.catch(() => {});
	render("Two.", 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Two."]));
	const waiting = render("Three.", 1);
	waiting.catch(() => {});
	await vi.advanceTimersByTimeAsync(20);
	// The session ran out; the reader signs in again before Three's wait is over.
	worker.expire();
	await expect(first).rejects.toMatchObject({ message: "ended" });
	await expect(waiting).rejects.toMatchObject({ message: "ended" });
	worker.finish();
	await vi.advanceTimersByTimeAsync(20);
	expect(worker.sent).toEqual(["One.", "Two."]);
});

it("makes the new Account its own request for a sentence the old one is still making", async () => {
	const { worker, render, signedInChanged } = await cappedReader();
	render("One.", 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One."]));
	signedInChanged();
	const theirs = render("One.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "One."]));
	// The old request ending does not drop the new Account's.
	worker.finish();
	await vi.advanceTimersByTimeAsync(20);
	const again = render("One.", 1);
	await vi.advanceTimersByTimeAsync(20);
	expect(worker.sent).toEqual(["One.", "One."]);
	worker.finish();
	expect((await theirs).words).toHaveLength(1);
	expect((await again).words).toHaveLength(1);
});

it("still makes one request for a sentence it goes back to after an Account change", async () => {
	const { worker, queue, signedInChanged } = await cappedReader();
	signedInChanged();
	queue.prepare("One.", [], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One."]));
	queue.prepare("Nine.", [], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Nine."]));
	const heard = queue.prepare("One.", [], 1);
	worker.finish();
	expect((await heard).words).toHaveLength(1);
	expect(worker.sent).toEqual(["One.", "Nine."]);
	worker.finish();
});

it("lets go of a sentence whose save never finishes after a fixed time", async () => {
	const { worker, render } = await cappedReader({
		cache: {
			...memoryAudioCache(),
			saver: () => never,
		},
	});
	const heard = render("Stuck.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["Stuck."]));
	worker.finish();
	expect((await heard).words).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(1000);
	expect((await render("Stuck.", 1)).words).toHaveLength(1);
	expect(worker.sent).toEqual(["Stuck."]);

	await vi.advanceTimersByTimeAsync(10_000);
	const later = render("Stuck.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["Stuck.", "Stuck."]));
	worker.finish();
	expect((await later).words).toHaveLength(1);
});

it("never sends the second half of a long sentence once the reader signs out", async () => {
	const { worker, render, signedInChanged } = await cappedReader();
	render("Other.", 1).catch(() => {});
	await vi.waitFor(() => expect(worker.sent).toEqual(["Other."]));
	const head = "a".repeat(195) + ",";
	const tail = "b".repeat(220) + ".";
	const heard = render(head + " " + tail, 1);
	heard.catch(() => {});
	// The second half waits for a place.
	await vi.waitFor(() => expect(worker.sent).toEqual(["Other.", head]));
	signedInChanged();
	worker.finish();
	worker.finish();
	await expect(heard).rejects.toMatchObject({ message: "ended" });
	await vi.advanceTimersByTimeAsync(20);
	expect(worker.sent).toEqual(["Other.", head]);
});

it("keeps sharing a sentence asked again after its first save got stuck, when that save ends", async () => {
	const saves: (() => void)[] = [];
	const { worker, render } = await cappedReader({
		cache: {
			...memoryAudioCache(),
			saver: () => () => new Promise<void>((resolve) => saves.push(resolve)),
		},
	});
	const first = render("Slow.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["Slow."]));
	worker.finish();
	await first;
	await vi.advanceTimersByTimeAsync(10_000);
	const second = render("Slow.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["Slow.", "Slow."]));
	// The first save ends late, while the second request is still being made.
	saves[0]?.();
	await vi.advanceTimersByTimeAsync(0);
	let heard = false;
	void render("Slow.", 1).then(() => {
		heard = true;
	});
	await vi.waitFor(() => {
		worker.finish();
		expect(heard).toBe(true);
	});
	expect((await second).words).toHaveLength(1);
	expect(worker.sent).toEqual(["Slow.", "Slow."]);
});

it("stops waiting on saved audio after one read gets stuck, until a read lands again", async () => {
	let unjam = () => {};
	const jammed = new Promise<void>((resolve) => {
		unjam = resolve;
	});
	const getEncoded = vi.fn(async () => {
		await jammed;
		return undefined;
	});
	const { worker, render, queue } = await cappedReader({
		cache: { ...memoryAudioCache(), getEncoded },
	});
	queue.prepare("One.", ["Two."], 1).catch(() => {});
	// Each is read once, and sent as soon as that read gives up.
	await vi.advanceTimersByTimeAsync(2000);
	expect(worker.sent).toEqual(["One.", "Two."]);
	expect(getEncoded).toHaveBeenCalledTimes(2);
	worker.finish();
	worker.finish();

	const three = render("Three.", 1);
	await vi.advanceTimersByTimeAsync(0);
	expect(worker.sent.at(-1)).toBe("Three.");
	expect(getEncoded).toHaveBeenCalledTimes(2);
	worker.finish();
	await three;

	unjam();
	await vi.advanceTimersByTimeAsync(0);
	const four = render("Four.", 1);
	await vi.advanceTimersByTimeAsync(0);
	expect(getEncoded).toHaveBeenCalledTimes(4);
	expect(worker.sent.at(-1)).toBe("Four.");
	worker.finish();
	await four;
});

it("sends both halves of a long sentence before the sentence after it", async () => {
	const { worker, queue } = await cappedReader();
	const head = "a".repeat(195) + ",";
	const tail = "b".repeat(220) + ".";
	const heard = queue.prepare(head + " " + tail, ["Next."], 1);
	await vi.waitFor(() => expect(worker.sent).toHaveLength(2));
	expect(worker.sent).toEqual([head, tail]);
	worker.finish(1);
	worker.finish();
	expect((await heard).words).toHaveLength(2);
	await vi.waitFor(() => expect(worker.sent.at(-1)).toBe("Next."));
	worker.finish();
});

// Spec (c)1: the place a refusal frees goes back to the sentences asked first, not to the
// sentence after them, nor to the second half of a long sentence's prefetched neighbour.
it("keeps the sentences asked first ahead of a waiting one after a refusal", async () => {
	const { worker, render } = await cappedReader({ occupied: 2 });
	for (const text of ["One.", "Two.", "Three."])
		render(text, 1).catch(() => {});
	await vi.waitFor(() => expect(worker.statuses).toEqual([429, 429]));
	worker.vacate();
	worker.vacate();
	await vi.advanceTimersByTimeAsync(1000);
	await vi.waitFor(() => expect(worker.sent).toHaveLength(4));
	expect(worker.sent).toEqual(["One.", "Two.", "One.", "Two."]);
	worker.finish();
	await vi.waitFor(() => expect(worker.sent.at(-1)).toBe("Three."));
	worker.finish();
	worker.finish();
});

it("keeps both halves of a long sentence ahead of the next one after a refusal", async () => {
	const { worker, queue } = await cappedReader({ occupied: 2 });
	const head = `${"a".repeat(195)},`;
	const tail = `${"b".repeat(220)}.`;
	queue.prepare(`${head} ${tail}`, ["Next."], 1).catch(() => {});
	await vi.waitFor(() => expect(worker.statuses).toEqual([429, 429]));
	worker.vacate();
	worker.vacate();
	await vi.advanceTimersByTimeAsync(1000);
	await vi.waitFor(() => expect(worker.sent).toHaveLength(4));
	expect(worker.sent.slice(2)).toEqual([head, tail]);
	worker.finish();
	worker.finish();
	await vi.waitFor(() => expect(worker.sent.at(-1)).toBe("Next."));
	worker.finish();
});

// Security M1 and spec (c)2: a Worker that asks for a rest gets one, and the reader a Device
// Voice meanwhile, with no request for each sentence.
it("asks for nothing until the time the Worker gives, once it refuses for too many timeouts", async () => {
	const { worker, render } = await cappedReader();
	worker.answers.push(() =>
		Response.json(
			{ error: "too_many_timeouts" },
			{ status: 429, headers: { "retry-after": "600" } },
		),
	);
	await expect(render("One.", 1)).rejects.toThrow("busy");
	await expect(render("Two.", 1)).rejects.toThrow("busy");
	await vi.advanceTimersByTimeAsync(599_000);
	await expect(render("Three.", 1)).rejects.toThrow("busy");
	expect(worker.sent).toEqual(["One."]);
	await vi.advanceTimersByTimeAsync(1000);
	const four = render("Four.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Four."]));
	worker.finish();
	expect((await four).words).toHaveLength(1);
});

it("rests a minute after the rate limiter refuses", async () => {
	const { worker, render } = await cappedReader();
	worker.answers.push(() =>
		Response.json(
			{ error: "too_many_requests" },
			{ status: 429, headers: { "retry-after": "60" } },
		),
	);
	await expect(render("One.", 1)).rejects.toThrow("busy");
	await vi.advanceTimersByTimeAsync(59_000);
	await expect(render("Two.", 1)).rejects.toThrow("busy");
	expect(worker.sent).toEqual(["One."]);
});

// Security L3: the Worker can refuse a sentence asked under another Account.
it("names the Account each sentence was asked under", async () => {
	let signedIn: string | undefined = "acc_a";
	const { worker, render } = await cappedReader({ account: () => signedIn });
	const first = render("One.", 1);
	signedIn = "acc_b";
	const second = render("Two.", 1);
	await vi.waitFor(() => expect(worker.sent).toHaveLength(2));
	expect(worker.bodies).toEqual([
		{ text: "One.", voice: "af_heart", speed: 1, account: "acc_a" },
		{ text: "Two.", voice: "af_heart", speed: 1, account: "acc_b" },
	]);
	worker.finish();
	worker.finish();
	await Promise.all([first, second]);
});

it("never sends the sentences waiting behind one the Worker says another Account's cookie carried", async () => {
	const { worker, render } = await cappedReader({ account: () => "acc_a" });
	worker.answers.push(() =>
		Response.json({ error: "account_changed" }, { status: 409 }),
	);
	const first = render("One.", 1);
	first.catch(() => {});
	const waiting = render("Two.", 1);
	waiting.catch(() => {});
	await expect(first).rejects.toMatchObject({ message: "ended" });
	await expect(waiting).rejects.toMatchObject({ message: "ended" });
	await vi.advanceTimersByTimeAsync(20);
	expect(worker.sent).toEqual(["One."]);
});

it("waits out the pause after a refusal before the waiting sentences try", async () => {
	const { worker, render } = await cappedReader({ occupied: 2 });
	for (const text of ["One.", "Two.", "Three.", "Four."])
		render(text, 1).catch(() => {});
	await vi.advanceTimersByTimeAsync(500);
	expect(worker.sent).toEqual(["One.", "Two."]);
	await vi.advanceTimersByTimeAsync(1000);
	expect(worker.sent).toHaveLength(4);
});

it("leaves no timer running once saved audio is read back", async () => {
	const { worker, render } = await cappedReader();
	const first = render("Once.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["Once."]));
	worker.finish();
	await first;
	await vi.runAllTimersAsync();
	expect((await render("Once.", 1)).cached).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
});

it("keeps making sentences after one fails to hash", async () => {
	const { worker, render } = await cappedReader();
	vi.mocked(crypto.subtle.digest).mockRejectedValueOnce(new Error("hash"));
	await expect(render("Broken.", 1)).rejects.toThrow("hash");
	const heard = render("Fine.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["Fine."]));
	worker.finish();
	expect((await heard).words).toHaveLength(1);
});

/** A long sentence in two halves, whose requests the test answers one at a time. */
async function halvesReader(cache: AudioCache = memoryAudioCache()) {
	const sound = fakeVoiceAudio();
	await sound.audio.unlock();
	const head = `${"a".repeat(195)},`;
	const tail = `${"b".repeat(220)}.`;
	const sent: string[] = [];
	const answers: ((response: Response) => void)[] = [];
	const render = createServerRenderer({
		audio: sound.audio,
		voice: "af_heart",
		cache,
		limiter: createLimiter(),
		fetcher: (_, init) => {
			sent.push(JSON.parse(String(init?.body)).text);
			return new Promise((resolve) => answers.push(resolve));
		},
	});
	return { head, tail, sent, answers, render };
}

it("asks for the first half first again, whichever half was refused first", async () => {
	const { head, tail, sent, answers, render } = await halvesReader();
	const heard = render(`${head} ${tail}`, 1);
	await vi.waitFor(() => expect(sent).toEqual([head, tail]));
	const refused = () =>
		Response.json({ error: "too_many_in_flight" }, { status: 429 });
	answers[1]?.(refused());
	await vi.advanceTimersByTimeAsync(10);
	answers[0]?.(refused());
	await vi.advanceTimersByTimeAsync(1000);
	expect(sent).toEqual([head, tail, head, tail]);
	answers[2]?.(reply([[0, 0, 1]]));
	answers[3]?.(reply([[0, 0, 1]]));
	expect((await heard).words).toHaveLength(2);
});

/** A cache whose second read of the half `slow` waits for `land`: the read made in its place. */
function slowSecondRead(slow: string) {
	const cache = memoryAudioCache();
	let reads = 0;
	let land = () => {};
	const key = btoa(slow);
	return {
		land: () => land(),
		reads: () => reads,
		cache: {
			...cache,
			getEncoded: async (asked: string) => {
				if (!asked.endsWith(key) || ++reads !== 2)
					return cache.getEncoded(asked);
				await new Promise<void>((resolve) => {
					land = resolve;
				});
				return undefined;
			},
		} satisfies AudioCache,
	};
}

it("does not send a half still reading the saved audio when the other half fails", async () => {
	const slow = slowSecondRead(`${"b".repeat(220)}.`);
	const { head, tail, sent, answers, render } = await halvesReader(slow.cache);
	const heard = render(`${head} ${tail}`, 1);
	heard.catch(() => {});
	await vi.waitFor(() => expect(slow.reads()).toBe(2));
	expect(sent).toEqual([head]);
	answers[0]?.(new Response(null, { status: 503 }));
	await expect(heard).rejects.toThrow("busy");
	slow.land();
	await vi.advanceTimersByTimeAsync(20);
	expect(sent).toEqual([head]);
});

it("still sends that half for another reader who waits for it", async () => {
	const slow = slowSecondRead(`${"b".repeat(220)}.`);
	const { head, tail, sent, answers, render } = await halvesReader(slow.cache);
	const heard = render(`${head} ${tail}`, 1);
	heard.catch(() => {});
	await vi.waitFor(() => expect(slow.reads()).toBe(2));
	const other = render(tail, 1);
	await vi.advanceTimersByTimeAsync(0);
	answers[0]?.(new Response(null, { status: 503 }));
	await expect(heard).rejects.toThrow("busy");
	slow.land();
	await vi.waitFor(() => expect(sent).toEqual([head, tail]));
	answers[1]?.(reply([[0, 0, 1]]));
	expect((await other).words).toHaveLength(1);
});

it("does not keep a sentence asked before the saved audio was cleared, even once Listen opens again", async () => {
	const cache = memoryAudioCache();
	const { worker, render } = await cappedReader({ cache });
	const one = render("One.", 1);
	const two = render("Two.", 1);
	const waiting = render("Three.", 1);
	await vi.waitFor(() => expect(worker.sent).toEqual(["One.", "Two."]));
	await cache.clear();
	(await cache.opening())();
	worker.finish();
	worker.finish();
	await Promise.all([one, two]);
	await vi.waitFor(() => expect(worker.sent.at(-1)).toBe("Three."));
	worker.finish();
	await waiting;
	await vi.advanceTimersByTimeAsync(20);
	expect(await cache.size()).toBe(0);
});
