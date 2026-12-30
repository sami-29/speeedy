import { type DBSchema, type IDBPDatabase, openDB } from "idb";

/**
 * The database saved quizzes (and, later, saved reminders) are kept in. It is its own, like
 * the voice's audio cache: the Library's version never changes for it, so a tab still
 * running an older app is never locked out. It is never synced and never in the backup file.
 */
export const AI_CACHE_NAME = "speeedy-ai-cache";

export type CacheKind = "quiz" | "reminder";

/**
 * One saved result of an AI action, under the content hash of the document it is about so
 * that deleting the document can find it. `data` is the kind's own record.
 */
export type CacheItem = {
	id: string;
	kind: CacheKind;
	contentHash: string;
	/** Epoch milliseconds. */
	savedAt: number;
	data: unknown;
};

/** Every call gives a safe answer when the browser's storage fails: nothing here throws. */
export type AiCache = {
	/** False when it could not be kept. */
	put(item: CacheItem): Promise<boolean>;
	get(id: string): Promise<CacheItem | undefined>;
	/** One document's items, the newest first. */
	byHash(contentHash: string, kind?: CacheKind): Promise<CacheItem[]>;
	remove(id: string): Promise<void>;
	/** Every item of one document. */
	removeByHash(contentHash: string): Promise<void>;
	/** The documents it holds items for, once each. */
	hashes(): Promise<string[]>;
	/** Removes every item whose document is not in `keep`. Returns how many went. */
	removeExcept(keep: ReadonlySet<string>): Promise<number>;
};

const newestFirst = (a: CacheItem, b: CacheItem) => b.savedAt - a.savedAt;

/** The cache in memory: for tests. */
export function memoryAiCache(): AiCache {
	const kept = new Map<string, CacheItem>();
	return {
		async put(item) {
			kept.set(item.id, structuredClone(item));
			return true;
		},
		async get(id) {
			const found = kept.get(id);
			return found && structuredClone(found);
		},
		async byHash(contentHash, kind) {
			return [...kept.values()]
				.filter(
					(each) =>
						each.contentHash === contentHash &&
						(kind === undefined || each.kind === kind),
				)
				.sort(newestFirst)
				.map((each) => structuredClone(each));
		},
		async remove(id) {
			kept.delete(id);
		},
		async removeByHash(contentHash) {
			for (const [id, each] of kept)
				if (each.contentHash === contentHash) kept.delete(id);
		},
		async hashes() {
			return [...new Set([...kept.values()].map((each) => each.contentHash))];
		},
		async removeExcept(keep) {
			let removed = 0;
			for (const [id, each] of kept) {
				if (keep.has(each.contentHash)) continue;
				kept.delete(id);
				removed++;
			}
			return removed;
		},
	};
}

interface AiSchema extends DBSchema {
	items: {
		key: string;
		value: CacheItem;
		indexes: { byHash: string };
	};
}

/** The cache in IndexedDB, shared by every tab. Never throws. */
export function createAiCache(options: { name?: string } = {}): AiCache {
	let opened: Promise<IDBPDatabase<AiSchema> | undefined> | undefined;
	const db = () => {
		opened ??= (async () => {
			try {
				return await openDB<AiSchema>(options.name ?? AI_CACHE_NAME, 1, {
					upgrade(upgrading) {
						upgrading
							.createObjectStore("items", { keyPath: "id" })
							.createIndex("byHash", "contentHash");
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

	/** Runs `use` on the open database, or gives `fallback` when anything fails. */
	async function safely<T>(
		fallback: T,
		use: (database: IDBPDatabase<AiSchema>) => Promise<T>,
	): Promise<T> {
		try {
			const database = await db();
			return database ? await use(database) : fallback;
		} catch {
			return fallback;
		}
	}

	return {
		put: (item) =>
			safely(false, async (database) => {
				await database.put("items", item);
				return true;
			}),
		get: (id) => safely(undefined, (database) => database.get("items", id)),
		byHash: (contentHash, kind) =>
			safely<CacheItem[]>([], async (database) =>
				(await database.getAllFromIndex("items", "byHash", contentHash))
					.filter((each) => kind === undefined || each.kind === kind)
					.sort(newestFirst),
			),
		remove: (id) =>
			safely(undefined, (database) => database.delete("items", id)),
		removeByHash: (contentHash) =>
			safely(undefined, async (database) => {
				const tx = database.transaction("items", "readwrite");
				const index = tx.store.index("byHash");
				let cursor = await index.openCursor(contentHash);
				while (cursor) {
					await cursor.delete();
					cursor = await cursor.continue();
				}
				await tx.done;
			}),
		hashes: () =>
			safely<string[]>([], async (database) => {
				const found = new Set<string>();
				const tx = database.transaction("items", "readonly");
				let cursor = await tx.store.index("byHash").openKeyCursor();
				while (cursor) {
					found.add(cursor.key);
					cursor = await cursor.continue();
				}
				await tx.done;
				return [...found];
			}),
		removeExcept: (keep) =>
			safely(0, async (database) => {
				const tx = database.transaction("items", "readwrite");
				let removed = 0;
				let cursor = await tx.store.openCursor();
				while (cursor) {
					if (!keep.has(cursor.value.contentHash)) {
						await cursor.delete();
						removed++;
					}
					cursor = await cursor.continue();
				}
				await tx.done;
				return removed;
			}),
	};
}
