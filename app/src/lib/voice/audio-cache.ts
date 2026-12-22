import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import type { Clip, ClipWord } from "./clip.ts";

/** Shared across Device and Server Voices, every document and speed. */
export const AUDIO_CACHE_BYTES = 500_000_000;

/** The database the voice's audio is kept in. */
export const AUDIO_CACHE_NAME = "speeedy-voice-audio";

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

/** The audio cache in IndexedDB, shared by every tab and document. Never throws. */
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
		}).catch(() => undefined);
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
				let total = 0;
				for (const entry of await meta.getAll()) {
					if (entry.key !== key) total += entry.bytes;
				}
				let cursor = await meta.index("byUsed").openCursor();
				while (cursor && total + bytes > cap) {
					if (cursor.value.key !== key) {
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
	});
}
