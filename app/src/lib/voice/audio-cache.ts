import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import type { Clip, ClipWord } from "./clip.ts";

/** Shared across Device and Server Voices, every document and speed. */
export const AUDIO_CACHE_BYTES = 500_000_000;

/** The database the voice's audio is kept in. */
export const AUDIO_CACHE_NAME = "speeedy-voice-audio";

/**
 * After the audio is cleared, no clip is saved for this long, in any tab. A sentence whose
 * audio was still being made when the reader signed out would otherwise land in the emptied
 * cache, for the next person to find. Long enough for a sentence's request; the cost is that
 * nothing is kept for a few seconds after a sign-out.
 */
export const CLEARED_QUIET_MS = 30_000;

/** How long clearing waits on a database that does not answer before it gives up. */
export const CLEAR_TIMEOUT_MS = 5_000;

/** The `meta` record that says when the audio was last cleared, so every tab sees it. */
const CLEARED_KEY = "\u0000cleared";

/**
 * Sentences' audio, kept so a sentence heard again (a rewind, a second read) plays at once.
 * Only the audio counts toward the cap; when a new clip would go over it, the clips played
 * longest ago go first. A clip bigger than the whole cap is not kept.
 */
export type Encoded = { audio: ArrayBuffer; words: ClipWord[] };
type Stored = Clip | Encoded;
type Store = {
	get(key: string): Promise<Stored | undefined>;
	put(key: string, clip: Stored): Promise<void>;
	/** Bytes of audio kept. */
	size(): Promise<number>;
	/**
	 * Removes every clip, and keeps new ones out for `CLEARED_QUIET_MS`. Unlike the rest it
	 * rejects when it cannot be sure the audio is gone (the database does not open or answer
	 * within `CLEAR_TIMEOUT_MS`), because its caller must tell the reader.
	 */
	clear(): Promise<void>;
};

export type AudioCache = Omit<Store, "get"> & {
	get(key: string): Promise<Clip | undefined>;
	getEncoded(key: string): Promise<Encoded | undefined>;
};

function audioCache(store: Store): AudioCache {
	return {
		...store,
		async get(key) {
			const clip = await store.get(key);
			return clip && "samples" in clip ? clip : undefined;
		},
		async getEncoded(key) {
			const clip = await store.get(key);
			return clip && "audio" in clip ? clip : undefined;
		},
	};
}

type CacheOptions = {
	cap?: number;
	/** How long `clear` waits on the database. Defaults to `CLEAR_TIMEOUT_MS`. */
	clearTimeoutMs?: number;
	/** When a clip was last played, for dropping the oldest. Defaults to `Date.now`. */
	now?: () => number;
};

const bytesOf = (clip: Stored) =>
	"audio" in clip ? clip.audio.byteLength : clip.samples.byteLength;

/** The audio cache in memory: for tests, and for a browser without IndexedDB. */
export function memoryAudioCache(options: CacheOptions = {}): AudioCache {
	const cap = options.cap ?? AUDIO_CACHE_BYTES;
	const now = options.now ?? Date.now;
	const kept = new Map<string, { clip: Stored; used: number }>();
	let total = 0;
	let clearedAt: number | undefined;
	return audioCache({
		async get(key) {
			const found = kept.get(key);
			if (!found) return undefined;
			found.used = now();
			return found.clip;
		},
		async put(key, clip) {
			const bytes = bytesOf(clip);
			if (bytes > cap) return;
			if (clearedAt !== undefined && now() - clearedAt < CLEARED_QUIET_MS)
				return;
			const old = kept.get(key);
			if (old) {
				total -= bytesOf(old.clip);
				kept.delete(key);
			}
			const oldest = [...kept.entries()].sort((a, b) => a[1].used - b[1].used);
			for (const [name, entry] of oldest) {
				if (total + bytes <= cap) break;
				total -= bytesOf(entry.clip);
				kept.delete(name);
			}
			kept.set(key, { clip, used: now() });
			total += bytes;
		},
		async size() {
			return total;
		},
		async clear() {
			kept.clear();
			total = 0;
			clearedAt = now();
		},
	});
}

interface AudioSchema extends DBSchema {
	/** The audio itself, read only when played. */
	clips: {
		key: string;
		value: Stored & { key: string };
	};
	/** Each clip's size and when it was last played, small enough to scan on every put. */
	meta: {
		key: string;
		value: { key: string; bytes: number; used: number };
		indexes: { byUsed: number };
	};
}

/** The audio cache in IndexedDB, shared by every tab and document. Never throws, but `clear`. */
export function createAudioCache(
	options: CacheOptions & { name?: string } = {},
): AudioCache {
	const cap = options.cap ?? AUDIO_CACHE_BYTES;
	const now = options.now ?? Date.now;
	let opened: Promise<IDBPDatabase<AudioSchema> | undefined> | undefined;
	const db = () => {
		opened ??= openDB<AudioSchema>(options.name ?? AUDIO_CACHE_NAME, 1, {
			upgrade(upgrading) {
				upgrading.createObjectStore("clips", { keyPath: "key" });
				upgrading
					.createObjectStore("meta", { keyPath: "key" })
					.createIndex("byUsed", "used");
			},
		}).catch(() => {
			// Not kept: the next call opens it again, so a failed clear can be tried again.
			opened = undefined;
			return undefined;
		});
		return opened;
	};

	return audioCache({
		async get(key) {
			try {
				const database = await db();
				if (!database) return undefined;
				const tx = database.transaction(["clips", "meta"], "readwrite");
				const [clip, meta] = await Promise.all([
					tx.objectStore("clips").get(key),
					tx.objectStore("meta").get(key),
				]);
				if (!clip || !meta) {
					await tx.done;
					return undefined;
				}
				await tx.objectStore("meta").put({ ...meta, used: now() });
				await tx.done;
				const { key: _key, ...stored } = clip;
				return stored;
			} catch {
				return undefined;
			}
		},
		async put(key, clip) {
			const bytes = bytesOf(clip);
			if (bytes > cap) return;
			try {
				const database = await db();
				if (!database) return;
				const tx = database.transaction(["clips", "meta"], "readwrite");
				const meta = tx.objectStore("meta");
				const clips = tx.objectStore("clips");
				// Read inside this transaction, so a clear is either before it or after it.
				const cleared = await meta.get(CLEARED_KEY);
				if (cleared && now() - cleared.used < CLEARED_QUIET_MS) {
					await tx.done;
					return;
				}
				let total = 0;
				for (const entry of await meta.getAll()) {
					if (entry.key !== key) total += entry.bytes;
				}
				let cursor = await meta.index("byUsed").openCursor();
				while (cursor && total + bytes > cap) {
					if (cursor.value.key !== key && cursor.value.key !== CLEARED_KEY) {
						total -= cursor.value.bytes;
						await clips.delete(cursor.value.key);
						await cursor.delete();
					}
					cursor = await cursor.continue();
				}
				await clips.put({ ...clip, key });
				await meta.put({ key, bytes, used: now() });
				await tx.done;
			} catch {
				// Out of quota or private browsing: the sentence is made again next time.
			}
		},
		async size() {
			try {
				const database = await db();
				if (!database) return 0;
				const all = await database.getAll("meta");
				return all.reduce((sum, entry) => sum + entry.bytes, 0);
			} catch {
				return 0;
			}
		},
		async clear() {
			// Emptied, not deleted: a connection another tab holds open cannot block that.
			if (typeof indexedDB === "undefined") return;
			const emptied = (async () => {
				const database = await db();
				if (!database) throw new Error("The saved audio could not be opened.");
				const tx = database.transaction(["clips", "meta"], "readwrite");
				await Promise.all([
					tx.objectStore("clips").clear(),
					tx.objectStore("meta").clear(),
					tx
						.objectStore("meta")
						.put({ key: CLEARED_KEY, bytes: 0, used: now() }),
					tx.done,
				]);
			})();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const stuck = new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error("The saved audio did not answer in time.")),
					options.clearTimeoutMs ?? CLEAR_TIMEOUT_MS,
				);
			});
			try {
				await Promise.race([emptied, stuck]);
			} finally {
				clearTimeout(timer);
				emptied.catch(() => undefined);
			}
		},
	});
}

/** The page's one audio cache, opened on first use. */
export const voiceCache = createAudioCache();
