import "fake-indexeddb/auto";
import { deleteDB, openDB } from "idb";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AUDIO_CACHE_BYTES,
	type AudioCache,
	createAudioCache,
	memoryAudioCache,
} from "../src/lib/voice/audio-cache.ts";
import type { Clip } from "../src/lib/voice/clip.ts";

let counter = 0;
const fresh = () => `speeedy-voice-test-${++counter}`;

/** A clip whose samples take `bytes` bytes (4 per sample). */
const clip = (bytes: number, mark = 1): Clip => ({
	samples: new Float32Array(bytes / 4).fill(mark),
	sampleRate: 24_000,
	words: [{ offset: 0, start: 0, end: 0.25 }],
});

function clock() {
	let time = 1_000;
	return { now: () => time++ };
}

const kinds: [string, (cap: number) => AudioCache][] = [
	["IndexedDB", (cap) => createAudioCache({ name: fresh(), cap, ...clock() })],
	["memory", (cap) => memoryAudioCache({ cap, ...clock() })],
];

/** A cache on a page where Listen has opened a text. */
async function listening(cache: AudioCache) {
	(await cache.opening())();
	return cache;
}

describe.each(kinds)("The voice's audio cache (%s)", (_, make) => {
	it("gives back the audio and word times it was given", async () => {
		const cache = await listening(make(10_000));
		await cache.saver()("a", clip(400, 7));
		const back = await cache.get("a");
		expect(back?.samples.length).toBe(100);
		expect(back?.samples[99]).toBe(7);
		expect(back?.sampleRate).toBe(24_000);
		expect(back?.words).toEqual([{ offset: 0, start: 0, end: 0.25 }]);
		expect(await cache.get("missing")).toBeUndefined();
	});

	it("drops the oldest clips first to stay under its cap", async () => {
		const cache = await listening(make(2_500));
		await cache.saver()("a", clip(1_000));
		await cache.saver()("b", clip(1_000));
		await cache.saver()("c", clip(1_000));
		expect(await cache.get("a")).toBeUndefined();
		expect(await cache.get("b")).toBeDefined();
		expect(await cache.get("c")).toBeDefined();
		expect(await cache.size()).toBeLessThanOrEqual(2_500);
	});

	it("counts a clip played again as new, so the one left unplayed goes first", async () => {
		const cache = await listening(make(2_500));
		await cache.saver()("a", clip(1_000));
		await cache.saver()("b", clip(1_000));
		await cache.get("a");
		await cache.saver()("c", clip(1_000));
		expect(await cache.get("a")).toBeDefined();
		expect(await cache.get("b")).toBeUndefined();
	});

	it("keeps nothing bigger than the whole cap", async () => {
		const cache = await listening(make(1_000));
		await cache.saver()("a", clip(400));
		await cache.saver()("huge", clip(4_000));
		expect(await cache.get("huge")).toBeUndefined();
		expect(await cache.get("a")).toBeDefined();
	});

	it("replaces a clip kept under the same name without counting it twice", async () => {
		const cache = await listening(make(2_500));
		await cache.saver()("a", clip(1_000));
		await cache.saver()("a", clip(1_000, 2));
		expect(await cache.size()).toBe(1_000);
		expect((await cache.get("a"))?.samples[0]).toBe(2);
	});
});

describe("The voice's audio cache", () => {
	it("holds up to 500 MB across every document, voice and speed", () => {
		expect(AUDIO_CACHE_BYTES).toBe(500_000_000);
	});

	it("is shared by every cache opened under the same name", async () => {
		const name = fresh();
		await (await listening(createAudioCache({ name, cap: 10_000 }))).saver()(
			"a",
			clip(400),
		);
		expect(
			await createAudioCache({ name, cap: 10_000 }).get("a"),
		).toBeDefined();
	});
});

/** A clock the test moves by hand. */
function handClock(start = 1_000) {
	let time = start;
	return {
		now: () => time,
		advance: (ms: number) => {
			time += ms;
		},
	};
}

const handKinds: [string, (clock: { now: () => number }) => AudioCache][] = [
	["IndexedDB", ({ now }) => createAudioCache({ name: fresh(), now })],
	["memory", ({ now }) => memoryAudioCache({ now })],
];

// Ticket 122: signing out and removing the synced Library clears the saved audio.
describe.each(handKinds)("Clearing the voice's audio (%s)", (_, make) => {
	it("leaves no clip and no size behind", async () => {
		const cache = await listening(make(handClock()));
		await cache.saver()("a", clip(400));
		await cache.saver()("b", clip(400));
		await cache.clear();
		expect(await cache.get("a")).toBeUndefined();
		expect(await cache.getEncoded("b")).toBeUndefined();
		expect(await cache.size()).toBe(0);
	});

	// Security L1: no clock decides it, so a slow sign-out or a clock change cannot let one in.
	it("drops a sentence asked before the clear, however late its save lands", async () => {
		const time = handClock();
		const cache = make(time);
		(await cache.opening())();
		await cache.clear();
		time.advance(24 * 60 * 60 * 1000);
		await cache.saver()("late", clip(400));
		expect(await cache.get("late")).toBeUndefined();
		expect(await cache.size()).toBe(0);
	});

	it("saves again for a text opened after the clear", async () => {
		const cache = make(handClock());
		await cache.clear();
		(await cache.opening())();
		await cache.saver()("next", clip(400));
		expect(await cache.get("next")).toBeDefined();
		expect(await cache.size()).toBe(400);
	});

	it("can be cleared again and again", async () => {
		const cache = make(handClock());
		await cache.clear();
		await cache.clear();
		(await cache.opening())();
		await cache.saver()("a", clip(400));
		await cache.clear();
		expect(await cache.size()).toBe(0);
		await cache.saver()("b", clip(400));
		expect(await cache.size()).toBe(0);
	});
});

describe("Clearing the voice's audio in IndexedDB", () => {
	afterEach(() => vi.restoreAllMocks());

	it("clears what another tab's open connection also holds, without waiting for it to close", async () => {
		const name = fresh();
		const time = handClock();
		const here = createAudioCache({ name, now: time.now });
		const other = createAudioCache({ name, now: time.now });
		(await other.opening())();
		await other.saver()("a", clip(400));
		expect(await here.get("a")).toBeDefined();
		await here.clear();
		expect(await other.get("a")).toBeUndefined();
		expect(await other.size()).toBe(0);
	});

	it("drops a late save from another tab, which cleared nothing itself", async () => {
		const name = fresh();
		const time = handClock();
		const here = createAudioCache({ name, now: time.now });
		const other = createAudioCache({ name, now: time.now });
		(await other.opening())();
		await other.saver()("a", clip(400));
		await here.clear();
		await other.saver()("late", clip(400));
		expect(await here.get("late")).toBeUndefined();
	});

	it("keeps another tab's Listen from saving after the clear, until it opens another text", async () => {
		const name = fresh();
		const here = createAudioCache({ name });
		const other = createAudioCache({ name });
		(await other.opening())();
		await here.clear();
		// Still on the text the clear was for, read by a Device Voice now.
		await other.saver()("one", clip(400));
		await other.saver()("two", clip(400));
		expect(await here.size()).toBe(0);
		(await other.opening())();
		await other.saver()("three", clip(400));
		expect(await here.get("three")).toBeDefined();
	});

	it("lets a tab that opened after the clear save", async () => {
		const name = fresh();
		await createAudioCache({ name }).clear();
		const later = createAudioCache({ name });
		(await later.opening())();
		await later.saver()("a", clip(400));
		expect(await later.size()).toBe(400);
	});

	it("does not count its own bookkeeping as audio, or drop it to make room", async () => {
		const time = handClock();
		const cache = createAudioCache({
			name: fresh(),
			cap: 1_000,
			now: time.now,
		});
		await cache.clear();
		(await cache.opening())();
		await cache.saver()("a", clip(600));
		await cache.saver()("b", clip(600));
		expect(await cache.size()).toBe(600);
		expect(await cache.get("b")).toBeDefined();
	});

	it("says so when the database cannot be opened, and works once it can", async () => {
		const name = fresh();
		// A newer version is already there, so opening the one this app knows fails.
		(await openDB(name, 2)).close();
		const cache = createAudioCache({ name, clearTimeoutMs: 1_000 });
		await expect(cache.clear()).rejects.toBeDefined();
		await deleteDB(name);
		(await cache.opening())();
		await cache.saver()("a", clip(400));
		expect(await cache.size()).toBe(400);
		await expect(cache.clear()).resolves.toBeUndefined();
		expect(await cache.size()).toBe(0);
	});

	it("gives up on a stuck database instead of hanging the sign-out", async () => {
		const cache = createAudioCache({ name: fresh(), clearTimeoutMs: 50 });
		vi.spyOn(indexedDB, "open").mockImplementation(
			() => new IDBOpenDBRequest(),
		);
		await expect(cache.clear()).rejects.toThrow(/stuck|time/i);
	});

	it("does not clear later, once it has said it could not", async () => {
		const name = fresh();
		// Another tab is still setting the database up, so every open waits behind it.
		let ready = false;
		const setUp = openDB(name, 1, {
			upgrade(db, _old, _new, tx) {
				db.createObjectStore("clips", { keyPath: "key" }).put({
					key: "a",
					...clip(400),
				});
				const meta = db.createObjectStore("meta", { keyPath: "key" });
				meta.createIndex("byUsed", "used");
				meta.put({ key: "a", bytes: 400, used: 1 });
				const hold = async () => {
					while (!ready) await tx.objectStore("meta").get("a");
				};
				void hold();
			},
		});
		const cache = createAudioCache({ name, clearTimeoutMs: 20 });
		await expect(cache.clear()).rejects.toThrow(/time/i);
		ready = true;
		(await setUp).close();
		// The next call waits for the same open, so by then a late clear would have run too.
		await cache.get("a");
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(await createAudioCache({ name }).get("a")).toBeDefined();
	});

	// Ticket 182: leaving Listen and coming back on the same text started saving again.
	it("never saves again for a text opened before another tab's clear, and does for the next", async () => {
		const name = fresh();
		const other = createAudioCache({ name });
		const here = createAudioCache({ name });
		const first = await here.opening();
		first();
		await here.saver()("before", clip(400));
		await other.clear();
		first();
		await here.saver()("one", clip(400));
		expect(await here.size()).toBe(0);
		const second = await here.opening();
		second();
		await here.saver()("two", clip(400));
		expect(await here.size()).toBe(400);
		// A paste's Undo goes back to the text from before the clear.
		first();
		await here.saver()("three", clip(400));
		expect(await here.size()).toBe(400);
	});

	it("saves nothing for a text shown after a clear that came while it was opening", async () => {
		const name = fresh();
		const other = createAudioCache({ name });
		const here = createAudioCache({ name });
		const begin = await here.opening();
		await other.clear();
		begin();
		await here.saver()("a", clip(400));
		expect(await here.size()).toBe(0);
	});

	it("saves nothing when this page clears while the last clear is still being read", async () => {
		const here = createAudioCache({ name: fresh() });
		const opening = here.opening();
		const clearing = here.clear();
		(await opening)();
		await clearing;
		await here.saver()("a", clip(400));
		expect(await here.size()).toBe(0);
	});

	it("opens the text without saving when the database does not answer", async () => {
		const here = createAudioCache({ name: fresh(), openingTimeoutMs: 20 });
		vi.spyOn(indexedDB, "open").mockImplementation(
			() => new IDBOpenDBRequest(),
		);
		(await here.opening())();
		// Dropped at once: a save that went to the database would never come back.
		await expect(here.saver()("a", clip(400))).resolves.toBeUndefined();
	});

	it("does not keep a sentence asked before any text was shown", async () => {
		const here = createAudioCache({ name: fresh() });
		const asked = here.saver();
		(await here.opening())();
		await asked("one", clip(400));
		expect(await here.size()).toBe(0);
		await here.saver()("two", clip(400));
		expect(await here.size()).toBe(400);
	});
});
