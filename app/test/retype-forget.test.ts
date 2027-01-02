import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
	UNDO_MS,
} from "../src/lib/library/store.ts";
import {
	forgettingRetype,
	memoryRetypeStore,
	type RetypeStore,
	reconcileRetype,
} from "../src/lib/retype/index.ts";

let counter = 0;
let clock = 10_000;
let store: LibraryStore;
let retype: RetypeStore;

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

async function add(text: string, deviceOnly = false) {
	const { meta } = await store.addDocument({
		document: doc(text),
		title: text,
		language: "en",
	});
	if (deviceOnly) await store.setDeviceOnly(meta.id, true);
	return meta;
}

const place = (offset: number) => ({ offset, finishedWords: 1 });
const hasPlace = async (hash: string) => (await retype.getPlace(hash)) !== null;
const sweep = () =>
	reconcileRetype({ store: retype, library: store, now: () => clock });

beforeEach(() => {
	clock = 10_000;
	retype = memoryRetypeStore({ now: () => clock });
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-retype-forget-${++counter}`,
		now: () => clock,
	});
});

afterEach(() => {
	store.close();
	vi.useRealTimers();
});

describe("reconciling the retype place with the Library", () => {
	it("keeps the place of a document that is there", async () => {
		const meta = await add("one");
		await retype.savePlace(meta.contentHash, place(5));
		await sweep();
		expect(await hasPlace(meta.contentHash)).toBe(true);
	});

	it("removes the place of a document that is gone, once Undo is over", async () => {
		const meta = await add("one");
		await retype.savePlace(meta.contentHash, place(5));
		await store.deleteDocument(meta.id);
		await sweep();
		expect(await hasPlace(meta.contentHash)).toBe(true);
		clock += UNDO_MS + 1;
		await sweep();
		expect(await hasPlace(meta.contentHash)).toBe(false);
	});

	it("removes the place of a hash no document ever had", async () => {
		await retype.savePlace("orphan", place(1));
		await sweep();
		expect(await hasPlace("orphan")).toBe(false);
	});

	it("keeps another document's place and a twin's shared hash", async () => {
		const a = await add("alpha");
		const b = await add("beta");
		await retype.savePlace(a.contentHash, place(1));
		await retype.savePlace(b.contentHash, place(2));
		await store.deleteDocument(a.id);
		clock += UNDO_MS + 1;
		await sweep();
		expect(await hasPlace(a.contentHash)).toBe(false);
		expect(await hasPlace(b.contentHash)).toBe(true);

		const twin = await add("twin");
		await retype.savePlace(twin.contentHash, place(3));
		const two = {
			list: async () => [twin, { ...twin, id: "twin-2" }],
			tombstones: async () => [],
		};
		await reconcileRetype({
			store: retype,
			library: two,
			now: () => clock,
		});
		expect(await hasPlace(twin.contentHash)).toBe(true);
		const oneLeft = { ...two, list: async () => [{ ...twin, id: "twin-2" }] };
		await reconcileRetype({
			store: retype,
			library: oneLeft,
			now: () => clock,
		});
		expect(await hasPlace(twin.contentHash)).toBe(true);
		const none = { ...two, list: async () => [] };
		await reconcileRetype({
			store: retype,
			library: none,
			now: () => clock,
		});
		expect(await hasPlace(twin.contentHash)).toBe(false);
	});

	it("removes nothing when the Library or the store fails", async () => {
		await retype.savePlace("h", place(1));
		await expect(
			reconcileRetype({
				store: retype,
				library: {
					list: async () => {
						throw new Error("storage failed");
					},
					tombstones: async () => [],
				},
				now: () => clock,
			}),
		).resolves.toBeUndefined();
		expect(await hasPlace("h")).toBe(true);
		await expect(
			reconcileRetype({
				store: {
					...retype,
					removePlacesExcept: async () => {
						throw new Error("quota");
					},
				},
				library: store,
				now: () => clock,
			}),
		).resolves.toBeUndefined();
	});
});

describe("the Library, as it forgets retype places", () => {
	const watched = () => forgettingRetype(store, { reconcile: () => sweep() });

	it("keeps a deleted document's place through Undo", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const library = watched();
		const meta = await add("one");
		await retype.savePlace(meta.contentHash, place(4));
		const removed = await library.deleteDocument(meta.id);
		await vi.advanceTimersByTimeAsync(100);
		expect(await hasPlace(meta.contentHash)).toBe(true);
		await library.restoreDocument(removed);
		clock += UNDO_MS + 1;
		await vi.advanceTimersByTimeAsync(UNDO_MS + 1_000);
		expect(await hasPlace(meta.contentHash)).toBe(true);
	});

	it("removes the place when the delete is past Undo", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const library = watched();
		const meta = await add("one");
		await retype.savePlace(meta.contentHash, place(4));
		await library.deleteDocument(meta.id);
		clock += UNDO_MS + 1;
		await vi.advanceTimersByTimeAsync(UNDO_MS + 1_000);
		expect(await hasPlace(meta.contentHash)).toBe(false);
	});

	it("does not let a failing store break a delete", async () => {
		const library = forgettingRetype(store, {
			reconcile: async () => {
				throw new Error("store failed");
			},
		});
		const meta = await add("one");
		await expect(library.deleteDocument(meta.id)).resolves.toBeDefined();
		expect(await store.get(meta.id)).toBeNull();
	});

	it("removes the place when another device's delete takes the document", async () => {
		const library = watched();
		const meta = await add("one");
		await retype.savePlace(meta.contentHash, place(4));
		await library.applySync([{ kind: "remove-document", id: meta.id }]);
		expect(await store.get(meta.id)).toBeNull();
		expect(await hasPlace(meta.contentHash)).toBe(false);
	});

	it("keeps the place when the remote delete leaves a device-only document", async () => {
		const library = watched();
		const meta = await add("one", true);
		await retype.savePlace(meta.contentHash, place(4));
		await library.applySync([{ kind: "remove-document", id: meta.id }]);
		expect(await store.get(meta.id)).not.toBeNull();
		expect(await hasPlace(meta.contentHash)).toBe(true);
	});

	it("leaves reading Position, Sessions, Training results and Daily Goal alone", async () => {
		const a = await add("alpha text");
		const b = await add("beta text");
		await store.savePosition(a.id, { block: 0, offset: 5 }, 0.5);
		await store.savePosition(b.id, { block: 0, offset: 3 }, 0.3);
		await store.setDailyGoal({ minutes: 20, effectiveDate: "2027-01-02" });
		await store.addSession({
			date: "2027-01-02",
			startedAt: clock,
			activeMs: 60_000,
			wordsRead: 200,
			wpm: 200,
			documentId: a.id,
		});
		await store.addTrainingResult({
			kind: "sprints",
			scores: { wpm: 300, comprehension: 80 },
		});
		const sessionsBefore = await store.sessions();
		const resultsBefore = await store.trainingResults();
		const goalsBefore = await store.dailyGoalChanges();
		const aBefore = await store.get(a.id);
		const bBefore = await store.get(b.id);

		await retype.savePlace(a.contentHash, place(12));
		await retype.addRun({
			wpm: 45,
			accuracy: 97,
			correctChars: 200,
			typedChars: 206,
			words: 40,
			activeMs: 90_000,
		});
		// Saving a typing place and a run changes nothing of the reading record.
		expect(await store.get(a.id)).toEqual(aBefore);
		expect(await store.get(b.id)).toEqual(bBefore);
		expect(await store.sessions()).toEqual(sessionsBefore);
		expect(await store.trainingResults()).toEqual(resultsBefore);
		expect(await store.dailyGoalChanges()).toEqual(goalsBefore);

		const library = forgettingRetype(store, { reconcile: () => sweep() });
		await library.deleteDocument(a.id);
		clock += UNDO_MS + 1;
		await sweep();
		expect(await hasPlace(a.contentHash)).toBe(false);
		expect(await store.get(b.id)).toEqual(bBefore);
		expect(await store.sessions()).toEqual(sessionsBefore);
		expect(await store.trainingResults()).toEqual(resultsBefore);
		expect(await store.dailyGoalChanges()).toEqual(goalsBefore);
	});
});
