import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import {
	DELETED_RETYPE_PLACE,
	isDeletedRetypePlace,
	retypePlaceKey,
} from "@speeedy/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createBackup } from "../src/lib/backup/create.ts";
import { restoreBackup } from "../src/lib/backup/restore.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
	UNDO_MS,
} from "../src/lib/library/store.ts";
import { memoryRetypeStore } from "../src/lib/retype/store.ts";
import {
	placeMaySync,
	recordRetypePlace,
	removeLocalPlace,
	saveLocalPlace,
	syncingRetype,
	takeSyncedRetypePlaces,
} from "../src/lib/retype/sync.ts";

// Retype typing places in the Library and Sync (ticket 124): each synced document's place is
// a Library setting named by its content hash; device-only documents never record one.

let counter = 0;
let clock = 100_000;
const opened: LibraryStore[] = [];

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

function openStore(): LibraryStore {
	const store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-retype-sync-${++counter}`,
		now: () => clock,
	});
	opened.push(store);
	return store;
}

async function add(
	store: LibraryStore,
	text = "one two three",
	deviceOnly = false,
) {
	const { meta } = await store.addDocument({
		document: doc(text),
		title: text,
		language: "en",
	});
	if (deviceOnly) await store.setDeviceOnly(meta.id, true);
	return meta;
}

afterEach(() => {
	while (opened.length > 0) opened.pop()?.close();
	clock = 100_000;
});

describe("recording a typing place for Sync", () => {
	it("keeps a synced document's place under the key named by its content hash", async () => {
		const store = openStore();
		const meta = await add(store);
		const retype = memoryRetypeStore({ now: () => clock });
		expect(await placeMaySync(store, meta.contentHash)).toBe(true);
		expect(
			await saveLocalPlace(store, retype, meta.contentHash, {
				offset: 4,
				finishedWords: 1,
			}),
		).toBe(true);
		expect(await retype.getPlace(meta.contentHash)).toMatchObject({
			offset: 4,
			finishedWords: 1,
		});
		expect((await store.settings())[retypePlaceKey(meta.contentHash)]).toEqual({
			value: { offset: 4, finishedWords: 1 },
			changedAt: clock,
		});

		clock += 1_000;
		await removeLocalPlace(store, retype, meta.contentHash);
		expect(await retype.getPlace(meta.contentHash)).toBeNull();
		expect(
			(await store.settings())[retypePlaceKey(meta.contentHash)],
		).toMatchObject({ value: DELETED_RETYPE_PLACE, changedAt: clock });
	});

	it("never records a key for a document kept on this device only, or one not here", async () => {
		const store = openStore();
		const kept = await add(store, "private text", true);
		const retype = memoryRetypeStore({ now: () => clock });
		expect(await placeMaySync(store, kept.contentHash)).toBe(false);
		await saveLocalPlace(store, retype, kept.contentHash, {
			offset: 4,
			finishedWords: 1,
		});
		await removeLocalPlace(store, retype, kept.contentHash);
		expect(await store.settings()).toEqual({});

		const orphan = "c".repeat(64);
		expect(await placeMaySync(store, orphan)).toBe(false);
		await saveLocalPlace(store, retype, orphan, {
			offset: 1,
			finishedWords: 0,
		});
		expect(await store.settings()).toEqual({});
	});

	it("syncs a shared text when one of two documents is not device-only", async () => {
		const hash = "d".repeat(64);
		const base = {
			id: "a",
			contentHash: hash,
			deviceOnly: true,
		};
		expect(
			await placeMaySync({ list: async () => [base] } as never, hash),
		).toBe(false);
		expect(
			await placeMaySync(
				{
					list: async () => [base, { ...base, id: "b", deviceOnly: false }],
				} as never,
				hash,
			),
		).toBe(true);
	});

	it("follows device-only on and off, and delete and undo, on the Library", async () => {
		const store = openStore();
		const meta = await add(store);
		const retype = memoryRetypeStore({ now: () => clock });
		const library = syncingRetype(store, { retype: () => retype });
		const key = retypePlaceKey(meta.contentHash);
		await saveLocalPlace(library, retype, meta.contentHash, {
			offset: 8,
			finishedWords: 2,
		});
		expect((await store.settings())[key]?.value).toEqual({
			offset: 8,
			finishedWords: 2,
		});

		clock += 1_000;
		await library.setDeviceOnly(meta.id, true);
		expect(isDeletedRetypePlace((await store.settings())[key]?.value)).toBe(
			true,
		);
		expect(await retype.getPlace(meta.contentHash)).not.toBeNull();

		clock += 1_000;
		await library.setDeviceOnly(meta.id, false);
		expect((await store.settings())[key]?.value).toEqual({
			offset: 8,
			finishedWords: 2,
		});

		clock += 1_000;
		const removed = await library.deleteDocument(meta.id);
		expect(isDeletedRetypePlace((await store.settings())[key]?.value)).toBe(
			true,
		);
		clock += 1_000;
		expect(await library.restoreDocument(removed)).toBe(true);
		expect((await store.settings())[key]?.value).toEqual({
			offset: 8,
			finishedWords: 2,
		});
	});

	it("does not create a key when toggling device-only on a document with no place", async () => {
		const store = openStore();
		const meta = await add(store);
		const retype = memoryRetypeStore({ now: () => clock });
		const library = syncingRetype(store, { retype: () => retype });
		await library.setDeviceOnly(meta.id, true);
		expect(await store.settings()).toEqual({});
	});

	it("never records a key when deleting a device-only document", async () => {
		const store = openStore();
		const meta = await add(store, "kept text", true);
		const retype = memoryRetypeStore({ now: () => clock });
		const library = syncingRetype(store, { retype: () => retype });
		await saveLocalPlace(library, retype, meta.contentHash, {
			offset: 4,
			finishedWords: 1,
		});
		await library.deleteDocument(meta.id);
		expect(await store.settings()).toEqual({});
	});

	it("records a delete when another device deletes the document", async () => {
		const store = openStore();
		const meta = await add(store);
		const retype = memoryRetypeStore({ now: () => clock });
		const library = syncingRetype(store, { retype: () => retype });
		await saveLocalPlace(library, retype, meta.contentHash, {
			offset: 4,
			finishedWords: 1,
		});
		clock += 1_000;
		await library.applySync([{ kind: "remove-document", id: meta.id }]);
		expect(await store.get(meta.id)).toBeNull();
		expect(
			isDeletedRetypePlace(
				(await store.settings())[retypePlaceKey(meta.contentHash)]?.value,
			),
		).toBe(true);
	});
});

describe("laying the Library's places over the device's store", () => {
	it("takes a place from another device and a delete from another device", async () => {
		const store = openStore();
		const meta = await add(store);
		const retype = memoryRetypeStore({ now: () => clock });
		const key = retypePlaceKey(meta.contentHash);
		await recordRetypePlace(store, meta.contentHash, {
			offset: 12,
			finishedWords: 3,
		});
		expect(await takeSyncedRetypePlaces(store, retype)).toBe(true);
		expect(await retype.getPlace(meta.contentHash)).toMatchObject({
			offset: 12,
			finishedWords: 3,
		});
		expect(await takeSyncedRetypePlaces(store, retype)).toBe(false);

		clock += 1_000;
		await recordRetypePlace(store, meta.contentHash, {
			offset: 12,
			finishedWords: 3,
		});
		await store.setSetting(key, { ...DELETED_RETYPE_PLACE });
		expect(await takeSyncedRetypePlaces(store, retype)).toBe(true);
		expect(await retype.getPlace(meta.contentHash)).toBeNull();
	});

	it("leaves a device-only document's place alone whatever the Library holds", async () => {
		const store = openStore();
		const meta = await add(store, "kept", true);
		const retype = memoryRetypeStore({ now: () => clock });
		await retype.savePlace(meta.contentHash, {
			offset: 1,
			finishedWords: 0,
		});
		await store.setSetting(retypePlaceKey(meta.contentHash), {
			offset: 99,
			finishedWords: 9,
		});
		expect(await takeSyncedRetypePlaces(store, retype)).toBe(false);
		expect(await retype.getPlace(meta.contentHash)).toMatchObject({
			offset: 1,
			finishedWords: 0,
		});
	});

	it("keeps a deleted document's place through its Undo window", async () => {
		const store = openStore();
		const meta = await add(store);
		const retype = memoryRetypeStore({ now: () => clock });
		await saveLocalPlace(store, retype, meta.contentHash, {
			offset: 6,
			finishedWords: 1,
		});
		await recordRetypePlace(store, meta.contentHash, {
			offset: 6,
			finishedWords: 1,
		});
		const before = clock;
		await store.deleteDocument(meta.id);
		await store.setSetting(retypePlaceKey(meta.contentHash), {
			...DELETED_RETYPE_PLACE,
		});
		expect(
			await takeSyncedRetypePlaces(store, retype, { now: () => before + 1 }),
		).toBe(false);
		expect(await retype.getPlace(meta.contentHash)).not.toBeNull();
		expect(
			await takeSyncedRetypePlaces(store, retype, {
				now: () => before + UNDO_MS + 1,
			}),
		).toBe(true);
		expect(await retype.getPlace(meta.contentHash)).toBeNull();
	});

	it("records a local place of a synced document the Library has no key for", async () => {
		const store = openStore();
		const meta = await add(store);
		const retype = memoryRetypeStore({ now: () => clock });
		await retype.savePlace(meta.contentHash, {
			offset: 7,
			finishedWords: 2,
		});
		expect(await takeSyncedRetypePlaces(store, retype)).toBe(false);
		expect(
			(await store.settings())[retypePlaceKey(meta.contentHash)]?.value,
		).toEqual({ offset: 7, finishedWords: 2 });
	});
});

describe("the backup file carries typing places", () => {
	it("includes a synced place and restores it onto the device's store", async () => {
		const source = openStore();
		const meta = await add(source);
		const retype = memoryRetypeStore({ now: () => clock });
		const key = retypePlaceKey(meta.contentHash);
		await saveLocalPlace(source, retype, meta.contentHash, {
			offset: 15,
			finishedWords: 3,
		});
		const backup = await (
			await createBackup(source, { now: () => clock })
		).blob.text();
		expect(JSON.parse(backup).settings).toContainEqual({
			key,
			value: { offset: 15, finishedWords: 3 },
			changedAt: clock,
		});

		const target = openStore();
		expect((await restoreBackup(target, backup)).ok).toBe(true);
		const restoredRetype = memoryRetypeStore({ now: () => clock });
		await takeSyncedRetypePlaces(target, restoredRetype);
		expect(await restoredRetype.getPlace(meta.contentHash)).toMatchObject({
			offset: 15,
			finishedWords: 3,
		});
	});

	it("never includes a device-only document's place", async () => {
		const store = openStore();
		const meta = await add(store, "kept", true);
		const retype = memoryRetypeStore({ now: () => clock });
		await saveLocalPlace(store, retype, meta.contentHash, {
			offset: 5,
			finishedWords: 1,
		});
		const backup = await (
			await createBackup(store, { now: () => clock })
		).blob.text();
		expect(JSON.parse(backup).settings).toEqual([]);
		expect(backup).not.toContain(retypePlaceKey(meta.contentHash));
	});
});
