import "fake-indexeddb/auto";
import { type Document, hashDocument } from "@speeedy/contracts";
import type { SyncDocument } from "@speeedy/sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";

// The Library as Sync sees it: the port the engine reads and writes through, over a real
// store on fake IndexedDB.

let counter = 0;
let clock = 1_000;
let store: LibraryStore;

const doc = (...paragraphs: string[]): Document => ({
	version: 1,
	blocks: paragraphs.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

beforeEach(() => {
	clock = 1_000;
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-port-${++counter}`,
		now: () => clock,
	});
});

afterEach(() => store.close());

const port = () => createLibraryPort(store, { now: () => clock });

const add = (text: string, extra: { sourceUrl?: string } = {}) =>
	store
		.addDocument({
			document: doc(text),
			title: "A title",
			language: "en",
			...extra,
		})
		.then(({ meta }) => meta);

const synced = async (
	text: string,
	over: Partial<SyncDocument> = {},
): Promise<SyncDocument> => ({
	id: "from-account",
	contentHash: await hashDocument(doc(text)),
	language: "en",
	title: "From the account",
	titleChangedAt: 0,
	languageOverride: null,
	languageOverrideChangedAt: 0,
	position: { block: 0, offset: 0 },
	progress: 0,
	positionChangedAt: 0,
	...over,
});

describe("reading the device", () => {
	it("gives each document's synced fields and its device-only state, and the generation", async () => {
		const meta = await add("one two three");
		const device = await port().readDevice("gen-1");
		expect(device.generation).toBe("gen-1");
		expect(device.documents).toEqual([
			{
				id: meta.id,
				contentHash: meta.contentHash,
				language: "en",
				title: "A title",
				titleChangedAt: 0,
				languageOverride: null,
				languageOverrideChangedAt: 0,
				position: { block: 0, offset: 0 },
				progress: 0,
				positionChangedAt: 0,
				deviceOnly: false,
				deviceOnlyChangedAt: 0,
			},
		]);
	});

	it("never carries a document's source URL (security review of #67)", async () => {
		await add("kept from a page", {
			sourceUrl: "https://example.com/secret-path",
		});
		const device = await port().readDevice(null);
		expect(JSON.stringify(device)).not.toContain("example.com");
		expect(device.documents[0]).not.toHaveProperty("sourceUrl");
	});

	it("carries deletes, Sessions, settings, goal changes and training results", async () => {
		const meta = await add("to be deleted");
		await store.addSession({
			documentId: meta.id,
			date: "2026-12-12",
			startedAt: 10,
			activeMs: 60_000,
			wordsRead: 300,
			wpm: 300,
		});
		await store.deleteDocument(meta.id);
		await store.setSetting("libraryLineHidden", true);
		await store.setDailyGoal({ minutes: 15, effectiveDate: "2026-12-12" });
		await store.addTrainingResult({ kind: "orp", scores: { accuracy: 0.9 } });

		const device = await port().readDevice(null);
		expect(device.tombstones).toEqual([
			{ id: meta.id, contentHash: meta.contentHash, deletedAt: 1_000 },
		]);
		expect(device.sessions).toHaveLength(1);
		expect(device.sessions[0]).toMatchObject({ documentId: meta.id, wpm: 300 });
		expect(device.settings).toEqual({
			libraryLineHidden: { value: true, changedAt: 1_000 },
		});
		expect(device.dailyGoalChanges).toHaveLength(1);
		expect(device.trainingResults).toHaveLength(1);
	});
});

describe("texts", () => {
	it("gives a document's text as the JSON the server hashes", async () => {
		const meta = await add("one two three");
		const text = await port().textOf(meta.id);
		expect(text).not.toBeNull();
		expect(await hashDocument(JSON.parse(text as string))).toBe(
			meta.contentHash,
		);
	});

	it("gives null for a document it does not hold", async () => {
		expect(await port().textOf("missing")).toBeNull();
	});

	it("keeps a document downloaded from the account, under the account's ID", async () => {
		const document = await synced("from elsewhere", {
			title: "Their title",
			position: { block: 0, offset: 5 },
			progress: 0.4,
			positionChangedAt: 900,
		});
		await port().receive(document, JSON.stringify(doc("from elsewhere")));
		const loaded = await store.load("from-account");
		expect(loaded?.meta).toMatchObject({
			title: "Their title",
			position: { block: 0, offset: 5 },
			progress: 0.4,
			positionChangedAt: 900,
			lastReadAt: 900,
			sourceUrl: null,
			deviceOnly: false,
		});
		expect(loaded?.document).toEqual(doc("from elsewhere"));
	});

	it("refuses a downloaded text whose hash is not the document's", async () => {
		const document = await synced("what the record says");
		await port().receive(document, JSON.stringify(doc("something else")));
		expect(await store.get("from-account")).toBeNull();
	});

	it("refuses a downloaded text that is not a document", async () => {
		const document = await synced("anything");
		await port().receive(document, "not json at all");
		expect(await store.get("from-account")).toBeNull();
	});
});

describe("applying the merge's writes", () => {
	it("takes a merged document's fields, its read time included", async () => {
		const meta = await add("one two three");
		await port().applyWrites([
			{
				kind: "update-document",
				document: {
					...(await synced("one two three")),
					id: meta.id,
					title: "Renamed elsewhere",
					titleChangedAt: 800,
					position: { block: 0, offset: 4 },
					progress: 0.5,
					positionChangedAt: 900,
				},
			},
		]);
		expect(await store.get(meta.id)).toMatchObject({
			title: "Renamed elsewhere",
			titleChangedAt: 800,
			position: { block: 0, offset: 4 },
			progress: 0.5,
			positionChangedAt: 900,
			lastReadAt: 900,
		});
	});

	it("re-keys a document onto its twin's ID in one step: text, Sessions and pointer move with it", async () => {
		const meta = await add("same text");
		await store.addSession({
			documentId: meta.id,
			date: "2026-12-12",
			startedAt: 10,
			activeMs: 1,
			wordsRead: 1,
			wpm: 60,
		});
		await store.setCurrent(meta.id);
		await port().applyWrites([
			{ kind: "rekey-document", from: meta.id, to: "twin-id" },
		]);
		expect(await store.get(meta.id)).toBeNull();
		const moved = await store.load("twin-id");
		expect(moved?.meta).toMatchObject({ id: "twin-id", title: "A title" });
		expect(moved?.document).toEqual(doc("same text"));
		expect((await store.sessions())[0]?.documentId).toBe("twin-id");
		expect(await store.currentId()).toBe("twin-id");
		expect(await store.tombstones()).toEqual([]);
	});

	it("lands a Position saved under a re-keyed document's old ID on its new one", async () => {
		const meta = await add("open in the reader");
		await port().applyWrites([
			{ kind: "rekey-document", from: meta.id, to: "twin-id" },
		]);
		await store.savePosition(meta.id, { block: 0, offset: 2 }, 0.5);
		expect(await store.get(meta.id)).toBeNull();
		expect((await store.get("twin-id"))?.position).toEqual({
			block: 0,
			offset: 2,
		});
	});

	it("removes a document deleted elsewhere without a delete of its own, and keeps its Sessions", async () => {
		const meta = await add("gone elsewhere");
		await store.addSession({
			documentId: meta.id,
			date: "2026-12-12",
			startedAt: 10,
			activeMs: 1,
			wordsRead: 1,
			wpm: 60,
		});
		await port().applyWrites([{ kind: "remove-document", id: meta.id }]);
		expect(await store.get(meta.id)).toBeNull();
		expect(await store.tombstones()).toEqual([]);
		expect(await store.sessions()).toHaveLength(1);
	});

	it("marks device-only and drops a confirmed delete", async () => {
		const kept = await add("keep here");
		const gone = await add("deleted here");
		await store.deleteDocument(gone.id);
		await port().applyWrites([
			{ kind: "set-device-only", id: kept.id, at: 700 },
			{ kind: "drop-tombstone", id: gone.id },
		]);
		expect(await store.get(kept.id)).toMatchObject({
			deviceOnly: true,
			deviceOnlyChangedAt: 700,
		});
		expect(await store.tombstones()).toEqual([]);
	});

	it("stores Sessions, settings, goal changes and training results with their own times", async () => {
		await port().applyWrites([
			{
				kind: "put-session",
				session: {
					id: "s-1",
					documentId: null,
					date: "2026-12-11",
					startedAt: 5,
					activeMs: 1_000,
					wordsRead: 10,
					wpm: 600,
				},
			},
			{
				kind: "put-setting",
				key: "libraryLineHidden",
				entry: { value: true, changedAt: 42 },
			},
			{
				kind: "put-goal-change",
				change: {
					id: "g-1",
					minutes: 20,
					effectiveDate: "2026-12-11",
					changedAt: 43,
				},
			},
			{
				kind: "put-training-result",
				result: { id: "t-1", kind: "orp", completedAt: 44, scores: { a: 1 } },
			},
		]);
		expect((await store.sessions()).map((each) => each.id)).toEqual(["s-1"]);
		expect(await store.settings()).toEqual({
			libraryLineHidden: { value: true, changedAt: 42 },
		});
		expect((await store.dailyGoalChanges())[0]).toMatchObject({ id: "g-1" });
		expect((await store.trainingResults())[0]).toMatchObject({ id: "t-1" });
	});

	it("leaves the document's text to the download, not to the record", async () => {
		await port().applyWrites([
			{ kind: "add-document", document: await synced("not here yet") },
		]);
		// A record without its text would show a broken card; the download adds both.
		expect(await store.get("from-account")).toBeNull();
	});
});
