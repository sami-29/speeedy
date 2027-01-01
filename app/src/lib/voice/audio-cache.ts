import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import type { Clip, ClipWord } from "./clip.ts";
import { TIMED_OUT, within } from "./within.ts";

/** Shared across Device and Server Voices, every document and speed. */
export const AUDIO_CACHE_BYTES = 500_000_000;

/** The database the voice's audio is kept in. */
export const AUDIO_CACHE_NAME = "speeedy-voice-audio";

/** How long opening a text waits to learn the last clear. Past it, the text saves nothing. */
export const OPENING_TIMEOUT_MS = 1_000;

/** How long clearing waits on a database that does not answer before it gives up. */
export const CLEAR_TIMEOUT_MS = 5_000;

/**
 * The `meta` record that names the last clear, so every tab sees it. Each clear gives it a new
 * generation. A sentence is saved only while the generation is the one read before its text was
 * opened. Otherwise a sentence still being made at the sign-out, or one from a text left open
 * in another tab, would land in the emptied cache for the next person to find. No clock decides
 * it, so a slow sign-out or a clock change cannot let one in (security L1).
 */
const CLEARED_KEY = "\u0000cleared";

/**
 * Sentences' audio, kept so a sentence heard again (a rewind, a second read) plays at once.
 * Only the audio counts toward the cap; when a new clip would go over it, the clips played
 * longest ago go first. A clip bigger than the whole cap is not kept.
 */
export type Encoded = { audio: ArrayBuffer; words: ClipWord[] };
type Stored = Clip | Encoded;
/** Makes the page's saves one opened text's. Call it again to go back to that text. */
export type StartSaving = () => void;
type Save = (key: string, clip: Stored) => Promise<void>;
type Store = {
	get(key: string): Promise<Stored | undefined>;
	/**
	 * How to save a sentence asked for now. Take it before the audio is made: a clear since then
	 * drops the save, even if another text has been opened since.
	 */
	saver(): Save;
	/** Bytes of audio kept. */
	size(): Promise<number>;
	/**
	 * A text is being opened. Wait for it before reading the text from the Library, and call
	 * what it gives when the text is shown: saves from there on are that text's. A clear since
	 * then ends its saving for good, however often Listen is left and opened again (ticket 182).
	 * Until a first text is shown, the page saves nothing.
	 */
	opening(): Promise<StartSaving>;
	/**
	 * Removes every clip, and keeps every text open now, in this page and every other one, from
	 * saving again. Unlike the rest it rejects when it cannot be sure the audio is gone (the
	 * database does not open or answer within `CLEAR_TIMEOUT_MS`), because its caller must tell
	 * the reader.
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
	/** How long `opening` waits on the database. Defaults to `OPENING_TIMEOUT_MS`. */
	openingTimeoutMs?: number;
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
	let generation = 0;
	let saving = 0;
	return audioCache({
		async get(key) {
			const found = kept.get(key);
			if (!found) return undefined;
			found.used = now();
			return found.clip;
		},
		saver() {
			const under = saving;
			return async (key, clip) => {
				const bytes = bytesOf(clip);
				if (bytes > cap || under !== generation) return;
				const old = kept.get(key);
				if (old) {
					total -= bytesOf(old.clip);
					kept.delete(key);
				}
				const oldest = [...kept.entries()].sort(
					(a, b) => a[1].used - b[1].used,
				);
				for (const [name, entry] of oldest) {
					if (total + bytes <= cap) break;
					total -= bytesOf(entry.clip);
					kept.delete(name);
				}
				kept.set(key, { clip, used: now() });
				total += bytes;
			};
		},
		async size() {
			return total;
		},
		async opening() {
			const under = generation;
			return () => {
				saving = under;
			};
		},
		async clear() {
			kept.clear();
			total = 0;
			generation++;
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
		/** `generation` only on the clear's own record. */
		value: { key: string; bytes: number; used: number; generation?: string };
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
	/**
	 * The last clear before the shown text was opened: `generation` is undefined when there was
	 * none. Undefined as a whole when no text is shown or it could not be read: nothing is saved.
	 */
	let saving: { generation: string | undefined } | undefined;
	/** Counts this page's clears, so a text being opened meanwhile saves nothing. */
	let clears = 0;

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
		saver() {
			const under = saving;
			return async (key, clip) => {
				const bytes = bytesOf(clip);
				if (!under || bytes > cap) return;
				try {
					const database = await db();
					if (!database) return;
					const tx = database.transaction(["clips", "meta"], "readwrite");
					const meta = tx.objectStore("meta");
					const clips = tx.objectStore("clips");
					// Read inside this transaction, so a clear is either before it or after it.
					const cleared = await meta.get(CLEARED_KEY);
					if (cleared?.generation !== under.generation) {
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
			};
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
		async opening() {
			const before = clears;
			const read = (async () => {
				const database = await db();
				if (!database) return undefined;
				const cleared = await database.get("meta", CLEARED_KEY);
				return { generation: cleared?.generation };
			})().catch(() => undefined);
			const last = await within(
				read,
				options.openingTimeoutMs ?? OPENING_TIMEOUT_MS,
			);
			const under = last === TIMED_OUT || before !== clears ? undefined : last;
			return () => {
				saving = under;
			};
		},
		async clear() {
			// Emptied, not deleted: a connection another tab holds open cannot block that.
			if (typeof indexedDB === "undefined") return;
			// Nothing more is saved here until another text is opened.
			clears++;
			saving = undefined;
			const late = new Error("The saved audio did not answer in time.");
			let gaveUp = false;
			let stop = () => {};
			const emptied = (async () => {
				const database = await db();
				if (gaveUp) throw late;
				if (!database) throw new Error("The saved audio could not be opened.");
				const tx = database.transaction(["clips", "meta"], "readwrite");
				stop = () => tx.abort();
				await Promise.all([
					tx.objectStore("clips").clear(),
					tx.objectStore("meta").clear(),
					tx.objectStore("meta").put({
						key: CLEARED_KEY,
						bytes: 0,
						used: now(),
						generation: crypto.randomUUID(),
					}),
					tx.done,
				]);
			})();
			emptied.catch(() => undefined);
			const wait = options.clearTimeoutMs ?? CLEAR_TIMEOUT_MS;
			if ((await within(emptied, wait)) !== TIMED_OUT) return;
			// The caller keeps the Library now, so its audio must not go later either.
			gaveUp = true;
			try {
				stop();
			} catch {
				// Too late to stop: it is being committed, and this says whether it was.
				if ((await within(emptied, wait)) !== TIMED_OUT) return;
			}
			throw late;
		},
	});
}

/** The page's one audio cache, opened on first use. */
export const voiceCache = createAudioCache();
