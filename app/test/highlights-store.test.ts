import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, describe, expect, it } from "vitest";
import type { Highlight } from "../src/lib/highlights/model.ts";
import {
	createHighlightStore,
	HIGHLIGHTS_DB_NAME,
	type HighlightStore,
	memoryHighlightStore,
} from "../src/lib/highlights/store.ts";
import {
	LIBRARY_DB_NAME,
	SCHEMA_VERSION as LIBRARY_SCHEMA_VERSION,
} from "../src/lib/library/store.ts";

let seq = 0;

const sample = (overrides: Partial<Highlight> = {}): Highlight => ({
	id: `hl-${++seq}`,
	contentHash: "hash-a",
	start: { block: 0, offset: 0 },
	end: { block: 0, offset: 10 },
	createdAt: 1000,
	updatedAt: 1000,
	...overrides,
});

function runContract(label: string, make: () => HighlightStore) {
	describe(`HighlightStore (${label})`, () => {
		let store: HighlightStore;

		afterEach(() => {
			store?.close();
		});

		it("persists, reads in reading order, and removes highlights by id", async () => {
			store = make();
			const second = sample({
				id: "h2",
				start: { block: 1, offset: 0 },
				end: { block: 1, offset: 5 },
			});
			const first = sample({
				id: "h1",
				start: { block: 0, offset: 2 },
				end: { block: 0, offset: 8 },
				note: "Remember this",
			});
			expect(await store.put(second)).toBe(true);
			expect(await store.put(first)).toBe(true);

			const loaded = await store.byHash("hash-a");
			expect(loaded.map((h) => h.id)).toEqual(["h1", "h2"]);
			expect(loaded[0]?.note).toBe("Remember this");
			expect(await store.get("h1")).toEqual(first);

			await store.remove("h1");
			expect(await store.get("h1")).toBeUndefined();
			expect((await store.byHash("hash-a")).map((h) => h.id)).toEqual(["h2"]);
		});

		it("replaces absorbed highlights atomically when joining", async () => {
			store = make();
			const h1 = sample({
				id: "h1",
				start: { block: 0, offset: 0 },
				end: { block: 0, offset: 5 },
			});
			const h2 = sample({
				id: "h2",
				start: { block: 0, offset: 10 },
				end: { block: 0, offset: 15 },
			});
			const other = sample({ id: "other", contentHash: "hash-b" });
			await store.put(h1);
			await store.put(h2);
			await store.put(other);

			const joined: Highlight = {
				...h1,
				end: { block: 0, offset: 15 },
				updatedAt: 2000,
			};
			expect(await store.replaceForHash("hash-a", ["h2"], joined)).toBe(true);
			expect(await store.byHash("hash-a")).toEqual([joined]);
			expect(await store.byHash("hash-b")).toEqual([other]);
		});

		it("removes all highlights for a hash or except a keep set", async () => {
			store = make();
			await store.put(sample({ id: "a1", contentHash: "hash-a" }));
			await store.put(sample({ id: "b1", contentHash: "hash-b" }));
			await store.put(sample({ id: "c1", contentHash: "hash-c" }));

			await store.removeByHash("hash-b");
			expect(await store.byHash("hash-b")).toEqual([]);
			expect(await store.byHash("hash-a")).toHaveLength(1);

			const removed = await store.removeExcept(new Set(["hash-a"]));
			expect(removed).toBe(1);
			expect(await store.byHash("hash-a")).toHaveLength(1);
			expect(await store.byHash("hash-c")).toEqual([]);
		});
	});
}

runContract("memory", () => memoryHighlightStore());
runContract("IndexedDB", () =>
	createHighlightStore({ name: `${HIGHLIGHTS_DB_NAME}-test-${++seq}` }),
);

describe("dedicated IndexedDB isolation", () => {
	it("lives in its own database without bumping or locking out an open Library v1 tab", async () => {
		expect(HIGHLIGHTS_DB_NAME).not.toBe(LIBRARY_DB_NAME);
		expect(LIBRARY_SCHEMA_VERSION).toBe(1);

		const libName = `${LIBRARY_DB_NAME}-coexist-${++seq}`;
		const hlName = `${HIGHLIGHTS_DB_NAME}-coexist-${++seq}`;

		// Simulate an older app tab holding speeedy-library open at version 1.
		const oldTabDb = await openDB(libName, 1, {
			upgrade(db) {
				db.createObjectStore("documents", { keyPath: "id" });
			},
		});
		let blocked = false;
		oldTabDb.addEventListener("versionchange", () => {
			blocked = true;
		});

		const store = createHighlightStore({ name: hlName });
		try {
			const h = sample({ id: "iso-1" });
			expect(await store.put(h)).toBe(true);
			expect(await store.byHash("hash-a")).toEqual([h]);
			expect(blocked).toBe(false);
		} finally {
			store.close();
			oldTabDb.close();
		}
	});
});
