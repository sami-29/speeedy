import "fake-indexeddb/auto";
import { type Document, hashDocument } from "@speeedy/contracts";
import { type ServerState, type SyncDocument, syncDevice } from "@speeedy/sync";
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
		pasted: placeOf(pasted),
	};
};

/** What the reader page keeps of a paste. */
const placeOf = ({
	meta,
	duplicate,
}: {
	meta: { id: string; contentHash: string };
	duplicate: boolean;
}) => ({ id: meta.id, contentHash: meta.contentHash, duplicate });

/** The text open before the paste, as the reader page keeps it. */
const keptOf = (meta: { id: string; contentHash: string }) => ({
	id: meta.id,
	contentHash: meta.contentHash,
});

describe("Undo after a paste", () => {
	it("removes a text the paste added, and makes the earlier text current again", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		clock = 4_000;
		await undoPaste(store, pasted, keptOf(earlier));
		expect((await store.list()).map((meta) => meta.id)).toEqual([earlier.id]);
		expect(await store.currentId()).toBe(earlier.id);
	});

	it("keeps the earlier text's Position and Text Speed as they were at the paste", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		clock = 4_000;
		await undoPaste(store, pasted, keptOf(earlier));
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
		expect(pasted).toEqual({
			id: before.id,
			contentHash: before.contentHash,
			duplicate: true,
		});
		clock = 4_000;
		await undoPaste(store, pasted, keptOf(earlier));
		expect(await store.get(before.id)).toEqual(held);
		expect(await store.tombstones()).toEqual([]);
		expect(await store.currentId()).toBe(earlier.id);
	});

	it("leaves no current text when the earlier text was not in the Library", async () => {
		const pasted = await add(store, "A pasted text.");
		await store.setCurrent(pasted.meta.id);
		await undoPaste(store, placeOf(pasted), null);
		expect(await store.list()).toEqual([]);
		expect(await store.currentId()).toBeNull();
	});

	it("does nothing to the Library for a paste the Library never held", async () => {
		const { meta: earlier } = await add(store, "The text being read.");
		await store.setCurrent(earlier.id);
		await undoPaste(store, null, keptOf(earlier));
		expect((await store.list()).map((meta) => meta.id)).toEqual([earlier.id]);
		expect(await store.currentId()).toBe(earlier.id);
	});
});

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

/** The account's text `text` under `id`, as Sync lists it on this device. */
const fromAccount = async (id: string, text: string) => {
	const record: SyncDocument = {
		id,
		contentHash: await hashDocument(doc(text)),
		language: "en",
		title: text,
		titleChangedAt: 0,
		languageOverride: null,
		languageOverrideChangedAt: 0,
		position: { block: 0, offset: 0 },
		progress: 0,
		positionChangedAt: 0,
	};
	await createLibraryPort(store).applyWrites([
		{ kind: "add-document", document: record },
	]);
	expect(await store.receiveDocument(record, doc(text))).toBe(true);
	return record;
};

/** Sync moves a text here to another ID. */
const rekey = (from: string, to: string) =>
	createLibraryPort(store).applyWrites([{ kind: "rekey-document", from, to }]);

describe("Undo after Sync moved a text", () => {
	it("leaves the text Sync put under the pasted text's old ID", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		await rekey(pasted.id, "moved-paste");
		const theirs = await fromAccount(pasted.id, "The account's text.");
		clock = 4_000;
		await undoPaste(store, pasted, keptOf(earlier));
		expect((await store.get(pasted.id))?.contentHash).toBe(theirs.contentHash);
		expect(await store.tombstones()).toEqual([]);
		expect(await store.currentId()).toBe(earlier.id);
	});

	it("keeps the account's copy a pasted text was moved onto, with no delete", async () => {
		// Another device kept the same text, and it is in the account.
		const other = device("other");
		await add(other, "A pasted text.");
		const up = await pass(other, emptyAccount, 1_000 + IMPORT_HOLD_MS);
		const theirs = up.push.uploads[0];
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		// The paste's hold ends: Sync moves it onto the account's copy.
		const here = await pass(store, up.server, 3_000 + IMPORT_HOLD_MS);
		await store.applySync(here.writes);
		expect(await store.get(pasted.id)).toBeNull();
		clock = 3_000 + IMPORT_HOLD_MS + 1;
		await undoPaste(store, pasted, keptOf(earlier));
		expect((await store.get(theirs as string))?.contentHash).toBe(
			pasted.contentHash,
		);
		expect(await store.tombstones()).toEqual([]);
		expect(await store.currentId()).toBe(earlier.id);
	});

	it("makes the earlier text current under the ID Sync moved it to", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		await rekey(earlier.id, "moved-earlier");
		await fromAccount(earlier.id, "The account's text.");
		clock = 4_000;
		expect(await undoPaste(store, pasted, keptOf(earlier))).toBe(
			"moved-earlier",
		);
		expect(await store.currentId()).toBe("moved-earlier");
	});
});

describe("Sync after Undo", () => {
	it("never sends a pasted text undone before it went up", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		clock = 4_000;
		await undoPaste(store, pasted, keptOf(earlier));
		const later = 3_000 + IMPORT_HOLD_MS + UNDO_MS;
		const result = await pass(store, emptyAccount, later);
		expect(result.push.uploads).toEqual([earlier.id]);
		expect(result.push.documents.map((each) => each.id)).toEqual([earlier.id]);
		expect(result.push.tombstones).toEqual([]);
	});

	it("never sends it when the page goes away right after Undo", async () => {
		const { earlier, pasted } = await readThenPaste("A pasted text.");
		clock = 4_000;
		await undoPaste(store, pasted, keptOf(earlier));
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
		await undoPaste(store, pasted, keptOf(earlier));
		const after = await pass(store, account, clock + UNDO_MS);
		expect(after.push.tombstones.map((each) => each.id)).toEqual([pasted.id]);
		const gone = await pass(other, after.server, clock + UNDO_MS + 1);
		await other.applySync(gone.writes);
		expect((await other.list()).map((meta) => meta.id)).toEqual([earlier.id]);
	});
});
