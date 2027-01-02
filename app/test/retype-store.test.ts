import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_CACHE_NAME } from "../src/lib/ai/cache.ts";
import { LIBRARY_DB_NAME } from "../src/lib/library/store.ts";
import {
	createRetypeStore,
	memoryRetypeStore,
	RETYPE_DB_NAME,
	type RetypeStore,
} from "../src/lib/retype/store.ts";

let counter = 0;
const fresh = () => `speeedy-retype-test-${++counter}`;

const run = {
	wpm: 60,
	accuracy: 98.5,
	correctChars: 300,
	typedChars: 305,
	words: 60,
	activeMs: 60_000,
};

const stores: [string, () => RetypeStore][] = [
	[
		"IndexedDB",
		() =>
			createRetypeStore({
				name: fresh(),
				now: () => 5_000,
			}),
	],
	["memory", () => memoryRetypeStore({ now: () => 5_000 })],
];

afterEach(() => {
	vi.unstubAllGlobals();
});

describe.each(stores)("The Retype store (%s)", (_, make) => {
	it("keeps one place per content hash, replaced on the next save", async () => {
		const store = make();
		expect(await store.getPlace("h1")).toBeNull();
		expect(await store.savePlace("h1", { offset: 10, finishedWords: 2 })).toBe(
			true,
		);
		expect(await store.getPlace("h1")).toEqual({
			contentHash: "h1",
			offset: 10,
			finishedWords: 2,
			updatedAt: 5_000,
		});
		expect(await store.savePlace("h1", { offset: 20, finishedWords: 4 })).toBe(
			true,
		);
		expect(await store.getPlace("h1")).toMatchObject({
			offset: 20,
			finishedWords: 4,
		});
		expect(await store.getPlace("h2")).toBeNull();
	});

	it("refuses a place with a missing hash or impossible numbers", async () => {
		const store = make();
		expect(await store.savePlace("", { offset: 0, finishedWords: 0 })).toBe(
			false,
		);
		for (const place of [
			{ offset: -1, finishedWords: 0 },
			{ offset: 1.5, finishedWords: 0 },
			{ offset: 0, finishedWords: -1 },
			{ offset: Number.NaN, finishedWords: 0 },
			{ offset: 0, finishedWords: Number.POSITIVE_INFINITY },
		])
			expect(await store.savePlace("h1", place), JSON.stringify(place)).toBe(
				false,
			);
		expect(await store.getPlace("h1")).toBeNull();
	});

	it("removes one place and lists the hashes it holds", async () => {
		const store = make();
		await store.savePlace("h1", { offset: 1, finishedWords: 0 });
		await store.savePlace("h2", { offset: 2, finishedWords: 1 });
		expect((await store.placeHashes()).sort()).toEqual(["h1", "h2"]);
		await store.removePlace("h1");
		expect(await store.getPlace("h1")).toBeNull();
		expect(await store.getPlace("h2")).not.toBeNull();
		expect(await store.placeHashes()).toEqual(["h2"]);
	});

	it("removes every place not in the keep list", async () => {
		const store = make();
		await store.savePlace("h1", { offset: 1, finishedWords: 0 });
		await store.savePlace("h2", { offset: 2, finishedWords: 1 });
		await store.savePlace("h3", { offset: 3, finishedWords: 2 });
		expect(await store.removePlacesExcept(new Set(["h2"]))).toBe(2);
		expect(await store.placeHashes()).toEqual(["h2"]);
		expect(await store.removePlacesExcept(new Set(["h2"]))).toBe(0);
		expect(await store.removePlacesExcept(new Set())).toBe(1);
		expect(await store.placeHashes()).toEqual([]);
	});

	it("keeps run results with numbers only, oldest first", async () => {
		const store = make();
		const first = await store.addRun({ ...run, words: 20 });
		expect(first).toEqual({
			id: 1,
			completedAt: 5_000,
			...run,
			words: 20,
		});
		const second = await store.addRun({ ...run, words: 25 });
		expect(second?.id).toBe(2);
		const runs = await store.runs();
		expect(runs.map((each) => each.words)).toEqual([20, 25]);
		for (const saved of runs) {
			expect(Object.keys(saved).sort()).toEqual([
				"accuracy",
				"activeMs",
				"completedAt",
				"correctChars",
				"id",
				"typedChars",
				"words",
				"wpm",
			]);
			expect(
				Object.values(saved).every((value) => typeof value === "number"),
			).toBe(true);
		}
	});

	it("ignores text or document fields passed with a result", async () => {
		const store = make();
		const saved = await store.addRun({
			...run,
			text: "secret words",
			title: "secret title",
			documentId: "doc-1",
			contentHash: "h1",
		} as never);
		expect(saved).not.toBeNull();
		const [stored] = await store.runs();
		expect(JSON.stringify(stored)).not.toContain("secret");
		expect(stored).not.toHaveProperty("text");
		expect(stored).not.toHaveProperty("title");
		expect(stored).not.toHaveProperty("documentId");
		expect(stored).not.toHaveProperty("contentHash");
	});

	it("refuses a result with non-finite or negative numbers", async () => {
		const store = make();
		for (const bad of [
			{ ...run, wpm: -1 },
			{ ...run, accuracy: Number.NaN },
			{ ...run, correctChars: Number.POSITIVE_INFINITY },
			{ ...run, typedChars: -0.5 },
			{ ...run, words: Number.NaN },
			{ ...run, activeMs: -5 },
		])
			expect(await store.addRun(bad), JSON.stringify(bad)).toBeNull();
		expect(await store.runs()).toEqual([]);
	});
});

describe("The Retype store's database", () => {
	it("is its own, never the Library's or the AI cache's", async () => {
		expect(RETYPE_DB_NAME).toBe("speeedy-retype");
		expect(RETYPE_DB_NAME).not.toBe(LIBRARY_DB_NAME);
		expect(RETYPE_DB_NAME).not.toBe(AI_CACHE_NAME);
		const name = fresh();
		const store = createRetypeStore({ name });
		await store.savePlace("h1", { offset: 1, finishedWords: 0 });
		const names = (await indexedDB.databases()).map((each) => each.name);
		expect(names).toContain(name);
		expect(names).not.toContain(LIBRARY_DB_NAME);
		expect(names).not.toContain(AI_CACHE_NAME);
		store.close();
	});

	it("survives a reload on the same database", async () => {
		const name = fresh();
		const first = createRetypeStore({ name, now: () => 100 });
		await first.savePlace("h1", { offset: 4, finishedWords: 1 });
		await first.addRun(run);
		first.close();
		const again = createRetypeStore({ name, now: () => 200 });
		expect(await again.getPlace("h1")).toMatchObject({
			offset: 4,
			finishedWords: 1,
		});
		expect(await again.runs()).toHaveLength(1);
		again.close();
	});

	it("never throws when the browser has no database to give", async () => {
		vi.stubGlobal("indexedDB", undefined);
		const store = createRetypeStore({ name: fresh() });
		expect(await store.savePlace("h1", { offset: 0, finishedWords: 0 })).toBe(
			false,
		);
		expect(await store.getPlace("h1")).toBeNull();
		expect(await store.placeHashes()).toEqual([]);
		expect(await store.removePlacesExcept(new Set())).toBe(0);
		expect(await store.addRun(run)).toBeNull();
		expect(await store.runs()).toEqual([]);
		await expect(store.removePlace("h1")).resolves.toBeUndefined();
		store.close();
	});

	it("never throws when the browser refuses to open it", async () => {
		vi.stubGlobal("indexedDB", {
			open() {
				throw new DOMException("blocked", "SecurityError");
			},
		});
		const store = createRetypeStore({ name: fresh() });
		expect(await store.savePlace("h1", { offset: 0, finishedWords: 0 })).toBe(
			false,
		);
		expect(await store.getPlace("h1")).toBeNull();
		expect(await store.addRun(run)).toBeNull();
		expect(await store.runs()).toEqual([]);
	});
});
