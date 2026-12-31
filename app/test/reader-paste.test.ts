import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { type ServerState, syncDevice } from "@speeedy/sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	IMPORT_HOLD_MS,
	LIBRARY_DB_NAME,
	type LibraryStore,
	UNDO_MS,
} from "../src/lib/library/store.ts";
import { undoPaste } from "../src/lib/reader/paste.ts";

// What Undo after a paste in the reader removes from the Library and what it keeps, on a real
// store over fake IndexedDB, and what Sync then does with the pasted text.

let counter = 0;
let clock = 1_000;
let ids = 0;
const stores: LibraryStore[] = [];

const device = (label: string) => {
	const store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-paste-${label}-${++counter}`,
		now: () => clock,
		newId: () => `${label}-${++ids}`,
	});
	stores.push(store);
	return store;
};

const doc = (...paragraphs: string[]): Document => ({
	version: 1,
	blocks: paragraphs.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

const add = (store: LibraryStore, text: string) =>
	store.addDocument({ document: doc(text), title: text, language: "en" });

let store: LibraryStore;

beforeEach(() => {
	clock = 1_000;
	store = device("here");
});

afterEach(() => {
	for (const each of stores.splice(0)) each.close();
});

/** The earlier text, read to a place at its own speed, then a paste opens another. */
const readThenPaste = async (pastedText: string) => {
	const { meta: earlier } = await add(store, "The text being read.");
	await store.setCurrent(earlier.id);
	clock = 2_000;
	await store.setTextSpeed(earlier.id, 420, earlier.contentHash);
	await store.savePosition(
		earlier.id,
		{ block: 0, offset: 9 },
		0.4,
		earlier.contentHash,
	);
	clock = 3_000;
	const pasted = await add(store, pastedText);
	await store.setCurrent(pasted.meta.id);
	return {
		earlier,
		pasted: { id: pasted.meta.id, duplicate: pasted.duplicate },
	};
};

describe("Undo after a paste", () => {
	it("removes a text the paste added, and makes the earlier text current again", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		clock = 4_000;
		await undoPaste(store, pasted, earlier.id);
		expect((await store.list()).map((meta) => meta.id)).toEqual([earlier.id]);
		expect(await store.currentId()).toBe(earlier.id);
	});

	it("keeps the earlier text's Position and Text Speed as they were at the paste", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		clock = 4_000;
		await undoPaste(store, pasted, earlier.id);
		const kept = await store.get(earlier.id);
		expect(kept?.position).toEqual({ block: 0, offset: 9 });
		expect(kept?.progress).toBe(0.4);
		expect(kept?.positionChangedAt).toBe(2_000);
		expect(kept?.wpm).toBe(420);
	});

	it("keeps a pasted text that was in the Library before, with its Position unchanged", async () => {
		const { meta: before } = await add(store, "Already kept.");
		await store.savePosition(
			before.id,
			{ block: 0, offset: 6 },
			0.5,
			before.contentHash,
		);
		const held = await store.get(before.id);
		const { earlier, pasted } = await readThenPaste("Already kept.");
		expect(pasted).toEqual({ id: before.id, duplicate: true });
		clock = 4_000;
		await undoPaste(store, pasted, earlier.id);
		expect(await store.get(before.id)).toEqual(held);
		expect(await store.tombstones()).toEqual([]);
		expect(await store.currentId()).toBe(earlier.id);
	});

	it("leaves no current text when the earlier text was not in the Library", async () => {
		const pasted = await add(store, "A pasted text.");
		await store.setCurrent(pasted.meta.id);
		await undoPaste(store, { id: pasted.meta.id, duplicate: false }, null);
		expect(await store.list()).toEqual([]);
		expect(await store.currentId()).toBeNull();
	});

	it("does nothing to the Library for a paste the Library never held", async () => {
		const { meta: earlier } = await add(store, "The text being read.");
		await store.setCurrent(earlier.id);
		await undoPaste(store, null, earlier.id);
		expect((await store.list()).map((meta) => meta.id)).toEqual([earlier.id]);
		expect(await store.currentId()).toBe(earlier.id);
	});
});

describe("Sync after Undo", () => {
	const emptyAccount: ServerState = {
		generation: "gen-1",
		documents: [],
		tombstones: [],
		sessions: [],
		settings: {},
		dailyGoalChanges: [],
		trainingResults: [],
	};

	const pass = async (
		on: LibraryStore,
		server: ServerState,
		now: number,
		sendHeld = false,
	) => {
		const result = syncDevice({
			device: await createLibraryPort(on, { now: () => now }).readDevice(
				server.generation,
			),
			server,
			now,
			newId: () => "fresh",
			sendHeld,
		});
		if (result.status !== "synced") throw new Error(result.status);
		return result;
	};

	it("never sends a pasted text undone before it went up", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		clock = 4_000;
		await undoPaste(store, pasted, earlier.id);
		const later = 3_000 + IMPORT_HOLD_MS + UNDO_MS;
		const result = await pass(store, emptyAccount, later);
		expect(result.push.uploads).toEqual([earlier.id]);
		expect(result.push.documents.map((each) => each.id)).toEqual([earlier.id]);
		expect(result.push.tombstones).toEqual([]);
	});

	it("never sends it when the page goes away right after Undo", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		clock = 4_000;
		await undoPaste(store, pasted, earlier.id);
		const result = await pass(store, emptyAccount, 4_001, true);
		expect(result.push.uploads).toEqual([earlier.id]);
		expect(result.push.tombstones).toEqual([]);
	});

	it("deletes from the account a pasted text that went up, so another device drops it", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		// The paste's hold ends and both texts go up.
		const up = await pass(store, emptyAccount, 3_000 + IMPORT_HOLD_MS);
		expect(up.push.uploads.sort()).toEqual([earlier.id, pasted.id].sort());
		const account = up.server;
		// The other device has both texts.
		const other = device("other");
		const there = await pass(other, account, 3_000 + IMPORT_HOLD_MS + 1);
		await other.applySync(there.writes);
		expect((await other.list()).map((meta) => meta.id).sort()).toEqual(
			[earlier.id, pasted.id].sort(),
		);
		clock = 3_000 + IMPORT_HOLD_MS + 2;
		await undoPaste(store, pasted, earlier.id);
		const after = await pass(store, account, clock + UNDO_MS);
		expect(after.push.tombstones.map((each) => each.id)).toEqual([pasted.id]);
		const gone = await pass(other, after.server, clock + UNDO_MS + 1);
		await other.applySync(gone.writes);
		expect((await other.list()).map((meta) => meta.id)).toEqual([earlier.id]);
	});
});
