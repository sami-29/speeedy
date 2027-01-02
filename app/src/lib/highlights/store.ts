import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { type Highlight, isHighlight, sortHighlights } from "./model.ts";

/**
 * The dedicated database Highlights live in. Keeping them out of `speeedy-library`
 * means `speeedy-library`'s schema version never bumps, so a tab still running an
 * older app is never locked out.
 */
export const HIGHLIGHTS_DB_NAME = "speeedy-highlights";

/** Every call gives a safe answer when browser storage fails: nothing here throws. */
export type HighlightStore = {
	put(highlight: Highlight): Promise<boolean>;
	get(id: string): Promise<Highlight | undefined>;
	/** One document's Highlights, in reading order. */
	byHash(contentHash: string): Promise<Highlight[]>;
	/**
	 * Atomically removes any absorbed Highlight IDs and writes the joined Highlight in
	 * one transaction.
	 */
	replaceForHash(
		contentHash: string,
		removeIds: readonly string[],
		upsert: Highlight,
	): Promise<boolean>;
	remove(id: string): Promise<void>;
	removeByHash(contentHash: string): Promise<void>;
	/** Removes every Highlight whose document hash is not in `keep`. Returns how many went. */
	removeExcept(keep: ReadonlySet<string>): Promise<number>;
	close(): void;
};

/** The store in memory: for tests. */
export function memoryHighlightStore(): HighlightStore {
	const kept = new Map<string, Highlight>();
	return {
		async put(highlight) {
			kept.set(highlight.id, structuredClone(highlight));
			return true;
		},
		async get(id) {
			const found = kept.get(id);
			return found && structuredClone(found);
		},
		async byHash(contentHash) {
			return sortHighlights(
				[...kept.values()]
					.filter((each) => each.contentHash === contentHash)
					.map((each) => structuredClone(each)),
			);
		},
		async replaceForHash(_contentHash, removeIds, upsert) {
			for (const id of removeIds) kept.delete(id);
			kept.set(upsert.id, structuredClone(upsert));
			return true;
		},
		async remove(id) {
			kept.delete(id);
		},
		async removeByHash(contentHash) {
			for (const [id, each] of kept) {
				if (each.contentHash === contentHash) kept.delete(id);
			}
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
		close() {},
	};
}

interface HighlightSchema extends DBSchema {
	highlights: {
		key: string;
		value: Highlight;
		indexes: { byHash: string };
	};
}

/** The Highlight store in IndexedDB, shared by every tab. Never throws. */
export function createHighlightStore(
	options: { name?: string } = {},
): HighlightStore {
	let opened: Promise<IDBPDatabase<HighlightSchema> | undefined> | undefined;
	const db = () => {
		opened ??= (async () => {
			try {
				return await openDB<HighlightSchema>(
					options.name ?? HIGHLIGHTS_DB_NAME,
					1,
					{
						upgrade(upgrading) {
							upgrading
								.createObjectStore("highlights", { keyPath: "id" })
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
					},
				);
			} catch {
				return undefined;
			}
		})();
		const attempt = opened;
		void attempt.then((database) => {
			if (!database && opened === attempt) opened = undefined;
		});
		return attempt;
	};

	async function safely<T>(
		fallback: T,
		use: (database: IDBPDatabase<HighlightSchema>) => Promise<T>,
	): Promise<T> {
		try {
			const database = await db();
			return database ? await use(database) : fallback;
		} catch {
			return fallback;
		}
	}

	return {
		put: (highlight) =>
			safely(false, async (database) => {
				await database.put("highlights", highlight);
				return true;
			}),
		get: (id) =>
			safely(undefined, async (database) => {
				const found = await database.get("highlights", id);
				return isHighlight(found) ? found : undefined;
			}),
		byHash: (contentHash) =>
			safely<Highlight[]>([], async (database) => {
				const raw = await database.getAllFromIndex(
					"highlights",
					"byHash",
					contentHash,
				);
				return sortHighlights(raw.filter(isHighlight));
			}),
		replaceForHash: (_contentHash, removeIds, upsert) =>
			safely(false, async (database) => {
				const tx = database.transaction("highlights", "readwrite");
				for (const id of removeIds) {
					await tx.store.delete(id);
				}
				await tx.store.put(upsert);
				await tx.done;
				return true;
			}),
		remove: (id) =>
			safely(undefined, (database) => database.delete("highlights", id)),
		removeByHash: (contentHash) =>
			safely(undefined, async (database) => {
				const tx = database.transaction("highlights", "readwrite");
				const index = tx.store.index("byHash");
				let cursor = await index.openCursor(contentHash);
				while (cursor) {
					await cursor.delete();
					cursor = await cursor.continue();
				}
				await tx.done;
			}),
		removeExcept: (keep) =>
			safely(0, async (database) => {
				const tx = database.transaction("highlights", "readwrite");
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
		close() {
			const current = opened;
			opened = undefined;
			void current?.then((database) => database?.close());
		},
	};
}
