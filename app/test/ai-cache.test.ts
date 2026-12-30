import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AI_CACHE_NAME,
	type AiCache,
	type CacheItem,
	createAiCache,
	memoryAiCache,
} from "../src/lib/ai/cache.ts";
import { LIBRARY_DB_NAME } from "../src/lib/library/store.ts";

let counter = 0;
const fresh = () => `speeedy-ai-test-${++counter}`;

const item = (
	id: string,
	contentHash: string,
	savedAt = 1,
	kind: CacheItem["kind"] = "quiz",
): CacheItem => ({ id, kind, contentHash, savedAt, data: { id } });

const kinds: [string, () => AiCache][] = [
	["IndexedDB", () => createAiCache({ name: fresh() })],
	["memory", () => memoryAiCache()],
];

describe.each(kinds)("The AI cache (%s)", (_, make) => {
	it("gives back an item as it was put", async () => {
		const cache = make();
		expect(await cache.put(item("a", "h1", 5))).toBe(true);
		expect(await cache.get("a")).toEqual(item("a", "h1", 5));
		expect(await cache.get("missing")).toBeUndefined();
	});

	it("replaces an item put again under the same id", async () => {
		const cache = make();
		await cache.put(item("a", "h1", 1));
		await cache.put({ ...item("a", "h1", 2), data: { changed: true } });
		expect((await cache.byHash("h1")).map((each) => each.data)).toEqual([
			{ changed: true },
		]);
	});

	it("lists one document's items, the newest first, and no other's", async () => {
		const cache = make();
		await cache.put(item("old", "h1", 1));
		await cache.put(item("new", "h1", 3));
		await cache.put(item("mid", "h1", 2));
		await cache.put(item("other", "h2", 9));
		expect((await cache.byHash("h1")).map((each) => each.id)).toEqual([
			"new",
			"mid",
			"old",
		]);
		expect(await cache.byHash("none")).toEqual([]);
	});

	it("lists one kind when asked, so reminders can share the database", async () => {
		const cache = make();
		await cache.put(item("q", "h1", 1, "quiz"));
		await cache.put(item("r", "h1", 2, "reminder"));
		expect((await cache.byHash("h1", "quiz")).map((each) => each.id)).toEqual([
			"q",
		]);
		expect(
			(await cache.byHash("h1", "reminder")).map((each) => each.id),
		).toEqual(["r"]);
		expect(await cache.byHash("h1")).toHaveLength(2);
	});

	it("removes every item of one document, of every kind, and nothing else", async () => {
		const cache = make();
		await cache.put(item("q", "h1", 1, "quiz"));
		await cache.put(item("r", "h1", 2, "reminder"));
		await cache.put(item("keep", "h2", 3));
		await cache.removeByHash("h1");
		expect(await cache.byHash("h1")).toEqual([]);
		expect(await cache.get("keep")).toBeDefined();
	});

	it("removes one item by its id", async () => {
		const cache = make();
		await cache.put(item("a", "h1"));
		await cache.put(item("b", "h1"));
		await cache.remove("a");
		expect((await cache.byHash("h1")).map((each) => each.id)).toEqual(["b"]);
	});

	it("names the documents it holds items for, once each", async () => {
		const cache = make();
		await cache.put(item("a", "h1"));
		await cache.put(item("b", "h1"));
		await cache.put(item("c", "h2"));
		expect((await cache.hashes()).sort()).toEqual(["h1", "h2"]);
	});

	it("removes every item whose document is not in the list it is given", async () => {
		const cache = make();
		await cache.put(item("a", "h1"));
		await cache.put(item("b", "h2"));
		await cache.put(item("c", "h3", 1, "reminder"));
		expect(await cache.removeExcept(new Set(["h2"]))).toBe(2);
		expect((await cache.hashes()).sort()).toEqual(["h2"]);
		expect(await cache.removeExcept(new Set(["h2"]))).toBe(0);
	});

	it("removes everything when given no document", async () => {
		const cache = make();
		await cache.put(item("a", "h1"));
		await cache.removeExcept(new Set());
		expect(await cache.hashes()).toEqual([]);
	});
});

describe("The AI cache's database", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("is its own, never the Library's, so a change here can't lock out an open tab", async () => {
		expect(AI_CACHE_NAME).toBe("speeedy-ai-cache");
		expect(AI_CACHE_NAME).not.toBe(LIBRARY_DB_NAME);
		const name = fresh();
		await createAiCache({ name }).put(item("a", "h1"));
		const names = (await indexedDB.databases()).map((each) => each.name);
		expect(names).toContain(name);
		expect(names).not.toContain(LIBRARY_DB_NAME);
	});

	it("never throws when the browser has no database to give", async () => {
		vi.stubGlobal("indexedDB", undefined);
		const cache = createAiCache({ name: fresh() });
		expect(await cache.put(item("a", "h1"))).toBe(false);
		expect(await cache.get("a")).toBeUndefined();
		expect(await cache.byHash("h1")).toEqual([]);
		expect(await cache.hashes()).toEqual([]);
		expect(await cache.removeExcept(new Set())).toBe(0);
		await expect(cache.removeByHash("h1")).resolves.toBeUndefined();
		await expect(cache.remove("a")).resolves.toBeUndefined();
	});

	it("never throws when the browser refuses to open it", async () => {
		vi.stubGlobal("indexedDB", {
			open() {
				throw new DOMException("blocked", "SecurityError");
			},
		});
		const cache = createAiCache({ name: fresh() });
		expect(await cache.put(item("a", "h1"))).toBe(false);
		expect(await cache.byHash("h1")).toEqual([]);
	});
});
