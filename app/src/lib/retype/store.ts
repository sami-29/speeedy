import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import type { RetypeResult } from "./speed.ts";
import { isRetypePlace, type RetypePlace } from "./target.ts";

/**
 * The device's own copy of Retype's places and its run results. It is its own database, like
 * the AI cache and the voice's audio cache: the Library's version never changes for it, so a
 * tab still running an older app is never locked out. A synced document's place is also a
 * Library setting (ticket 124), so it syncs and travels in the backup file; run results stay
 * on this device only.
 */
export const RETYPE_DB_NAME = "speeedy-retype";

/** One document's saved place, under its content hash so deleting the text can find it. */
export type StoredPlace = {
	contentHash: string;
	offset: number;
	finishedWords: number;
	updatedAt: number;
};

/**
 * One saved Retype run. Every value is a number: no text, title or document id is kept.
 * `id` is the store's own ascending key.
 */
export type StoredRetypeRun = {
	id: number;
	completedAt: number;
	wpm: number;
	accuracy: number;
	correctChars: number;
	typedChars: number;
	words: number;
	activeMs: number;
};

/** Every call gives a safe answer when the browser's storage fails: nothing here throws. */
export type RetypeStore = {
	getPlace(contentHash: string): Promise<StoredPlace | null>;
	/** False when it could not be kept or the place is not valid. */
	savePlace(contentHash: string, place: RetypePlace): Promise<boolean>;
	removePlace(contentHash: string): Promise<void>;
	/** The content hashes it holds a place for. */
	placeHashes(): Promise<string[]>;
	/** Removes every place whose content hash is not in `keep`. Returns how many went. */
	removePlacesExcept(keep: ReadonlySet<string>): Promise<number>;
	/** Saves one run result. Null when it could not be kept or a number is invalid. */
	addRun(result: RetypeResult, at?: number): Promise<StoredRetypeRun | null>;
	/** Every saved run, oldest first. */
	runs(): Promise<StoredRetypeRun[]>;
	close(): void;
};

export type RetypeStoreOptions = {
	/** The IndexedDB name. Tests use their own. */
	name?: string;
	now?: () => number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isNonNegativeInteger = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isNonNegativeNumber = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

const timeAt = (value: unknown): number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

function readPlace(value: unknown): StoredPlace | null {
	if (!isRecord(value)) return null;
	const { contentHash, offset, finishedWords, updatedAt } = value;
	if (typeof contentHash !== "string" || contentHash === "") return null;
	if (!isRetypePlace({ offset, finishedWords })) return null;
	if (!isNonNegativeNumber(updatedAt)) return null;
	return {
		contentHash,
		offset: offset as number,
		finishedWords: finishedWords as number,
		updatedAt,
	};
}

function readRun(value: unknown): StoredRetypeRun | null {
	if (!isRecord(value)) return null;
	const {
		id,
		completedAt,
		wpm,
		accuracy,
		correctChars,
		typedChars,
		words,
		activeMs,
	} = value;
	if (!isNonNegativeInteger(id)) return null;
	if (
		!isNonNegativeNumber(completedAt) ||
		!isNonNegativeNumber(wpm) ||
		!isNonNegativeNumber(accuracy) ||
		!isNonNegativeNumber(correctChars) ||
		!isNonNegativeNumber(typedChars) ||
		!isNonNegativeNumber(words) ||
		!isNonNegativeNumber(activeMs)
	)
		return null;
	return {
		id,
		completedAt,
		wpm,
		accuracy,
		correctChars,
		typedChars,
		words,
		activeMs,
	};
}

function placeRecord(
	contentHash: string,
	place: RetypePlace,
	updatedAt: number,
): StoredPlace | null {
	if (typeof contentHash !== "string" || contentHash === "") return null;
	if (!isRetypePlace(place)) return null;
	return {
		contentHash,
		offset: place.offset,
		finishedWords: place.finishedWords,
		updatedAt: timeAt(updatedAt),
	};
}

function runRecord(
	result: RetypeResult,
	completedAt: number,
	id?: number,
): StoredRetypeRun | null {
	if (!isRecord(result)) return null;
	const { wpm, accuracy, correctChars, typedChars, words, activeMs } = result;
	if (
		!isNonNegativeNumber(wpm) ||
		!isNonNegativeNumber(accuracy) ||
		!isNonNegativeNumber(correctChars) ||
		!isNonNegativeNumber(typedChars) ||
		!isNonNegativeNumber(words) ||
		!isNonNegativeNumber(activeMs)
	)
		return null;
	const record = {
		completedAt: timeAt(completedAt),
		wpm,
		accuracy,
		correctChars,
		typedChars,
		words,
		activeMs,
	};
	return { id: id ?? 0, ...record };
}

const ascending = (a: StoredRetypeRun, b: StoredRetypeRun) =>
	a.completedAt - b.completedAt || a.id - b.id;

/** The store in memory: for tests. */
export function memoryRetypeStore(
	options: { now?: () => number } = {},
): RetypeStore {
	const now = options.now ?? Date.now;
	const places = new Map<string, StoredPlace>();
	const runs: StoredRetypeRun[] = [];
	let nextId = 1;

	return {
		async getPlace(contentHash) {
			const found = places.get(contentHash);
			return found ? readPlace(structuredClone(found)) : null;
		},
		async savePlace(contentHash, place) {
			const record = placeRecord(contentHash, place, now());
			if (!record) return false;
			places.set(contentHash, record);
			return true;
		},
		async removePlace(contentHash) {
			places.delete(contentHash);
		},
		async placeHashes() {
			return [...places.keys()].sort((a, b) => a.localeCompare(b));
		},
		async removePlacesExcept(keep) {
			let removed = 0;
			for (const hash of [...places.keys()]) {
				if (keep.has(hash)) continue;
				places.delete(hash);
				removed++;
			}
			return removed;
		},
		async addRun(result, at = now()) {
			const raw = runRecord(result, at);
			if (!raw) return null;
			const stored: StoredRetypeRun = { ...raw, id: nextId++ };
			runs.push(stored);
			return structuredClone(stored);
		},
		async runs() {
			return runs.map((record) => structuredClone(record)).sort(ascending);
		},
		close() {
			// Nothing to close in memory.
		},
	};
}

interface RetypeSchema extends DBSchema {
	places: {
		key: string;
		value: StoredPlace;
	};
	runs: {
		key: number;
		value: StoredRetypeRun;
		indexes: { byCompletedAt: number };
	};
}

/** The store in IndexedDB, shared by every tab. Never throws. */
export function createRetypeStore(
	options: RetypeStoreOptions = {},
): RetypeStore {
	const now = options.now ?? Date.now;
	let opened: Promise<IDBPDatabase<RetypeSchema> | undefined> | undefined;
	const db = () => {
		opened ??= (async () => {
			try {
				return await openDB<RetypeSchema>(options.name ?? RETYPE_DB_NAME, 1, {
					upgrade(upgrading) {
						upgrading.createObjectStore("places", {
							keyPath: "contentHash",
						});
						upgrading
							.createObjectStore("runs", {
								keyPath: "id",
								autoIncrement: true,
							})
							.createIndex("byCompletedAt", "completedAt");
					},
					// A newer app wants a newer version: let it through.
					blocking(_current, _wanted, event) {
						opened = undefined;
						(event.target as IDBDatabase).close();
					},
					terminated() {
						opened = undefined;
					},
				});
			} catch {
				return undefined;
			}
		})();
		// A failed open is tried again by the next call, not remembered.
		const attempt = opened;
		void attempt.then((database) => {
			if (!database && opened === attempt) opened = undefined;
		});
		return attempt;
	};

	async function safely<T>(
		fallback: T,
		use: (database: IDBPDatabase<RetypeSchema>) => Promise<T>,
	): Promise<T> {
		try {
			const database = await db();
			return database ? await use(database) : fallback;
		} catch {
			return fallback;
		}
	}

	return {
		getPlace: (contentHash) =>
			safely(null, async (database) =>
				readPlace(await database.get("places", contentHash)),
			),
		savePlace: (contentHash, place) =>
			safely(false, async (database) => {
				const record = placeRecord(contentHash, place, now());
				if (!record) return false;
				await database.put("places", record);
				return true;
			}),
		removePlace: (contentHash) =>
			safely(undefined, (database) => database.delete("places", contentHash)),
		placeHashes: () =>
			safely<string[]>([], async (database) => {
				const keys = await database.getAllKeys("places");
				return keys
					.filter((key): key is string => typeof key === "string")
					.sort((a, b) => a.localeCompare(b));
			}),
		removePlacesExcept: (keep) =>
			safely(0, async (database) => {
				const tx = database.transaction("places", "readwrite");
				let removed = 0;
				let cursor = await tx.store.openCursor();
				while (cursor) {
					if (!keep.has(String(cursor.key))) {
						await cursor.delete();
						removed++;
					}
					cursor = await cursor.continue();
				}
				await tx.done;
				return removed;
			}),
		addRun: (result, at = now()) =>
			safely<StoredRetypeRun | null>(null, async (database) => {
				const raw = runRecord(result, at);
				if (!raw) return null;
				const { id: _unused, ...withoutId } = raw;
				const key = await database.add("runs", withoutId as StoredRetypeRun);
				const stored = readRun({
					...withoutId,
					id: Number(key),
				});
				return stored;
			}),
		runs: () =>
			safely<StoredRetypeRun[]>([], async (database) => {
				const all = await database.getAllFromIndex("runs", "byCompletedAt");
				return all
					.flatMap((each) => {
						const record = readRun(each);
						return record ? [record] : [];
					})
					.sort(ascending);
			}),
		close() {
			const pending = opened;
			opened = undefined;
			pending?.then(
				(database) => database?.close(),
				() => undefined,
			);
		},
	};
}
