import "fake-indexeddb/auto";
import {
	BACKUP_VERSION,
	type Document,
	hashDocument,
} from "@speeedy/contracts";
import type { SyncDocument } from "@speeedy/sync";
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBackup } from "../src/lib/backup/create.ts";
import { restoreBackup } from "../src/lib/backup/restore.ts";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
	SCHEMA_VERSION,
	textSpeed,
} from "../src/lib/library/store.ts";
import { watchWrites } from "../src/lib/sync/changes.ts";

// Each text keeps its own speed (ticket 142): the Library holds it on the document record,
// beside the language override; Sync and the backup file carry it (ticket 143).

let counter = 0;
let clock = 1_000;
let name: string;
let store: LibraryStore;

const doc = (...paragraphs: string[]): Document => ({
	version: 1,
	blocks: paragraphs.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

beforeEach(() => {
	clock = 1_000;
	name = `${LIBRARY_DB_NAME}-text-speed-${++counter}`;
	store = createLibraryStore({ name, now: () => clock });
});

afterEach(() => store.close());

const add = (text: string) =>
	store
		.addDocument({ document: doc(text), title: "A title", language: "en" })
		.then(({ meta }) => meta);

const port = () => createLibraryPort(store, { now: () => clock });

const fromAccount = async (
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

describe("a text's own speed", () => {
	it("is not set on a new text, which follows the Usual Speed", async () => {
		const meta = await add("one two three");
		expect(textSpeed(meta)).toBeNull();
	});

	it("is kept with the time it changed", async () => {
		const meta = await add("one two three");
		clock = 5_000;
		const set = await store.setTextSpeed(meta.id, 450);
		expect(set).toMatchObject({ wpm: 450, wpmChangedAt: 5_000 });
		expect(textSpeed((await store.get(meta.id)) ?? meta)).toBe(450);
		expect((await store.load(meta.id))?.meta).toMatchObject({ wpm: 450 });
	});

	it("can be cleared, so the text follows the Usual Speed again", async () => {
		const meta = await add("one two three");
		await store.setTextSpeed(meta.id, 450);
		clock = 6_000;
		const cleared = await store.setTextSpeed(meta.id, null);
		expect(textSpeed(cleared)).toBeNull();
		expect(cleared.wpmChangedAt).toBe(6_000);
	});

	it("doesn't stamp a speed that is already the text's", async () => {
		const meta = await add("one two three");
		clock = 5_000;
		await store.setTextSpeed(meta.id, 450);
		clock = 6_000;
		expect((await store.setTextSpeed(meta.id, 450)).wpmChangedAt).toBe(5_000);
		// Never set and cleared: still nothing to stamp.
		const other = await add("four five six");
		expect((await store.setTextSpeed(other.id, null)).wpmChangedAt).toBe(
			undefined,
		);
	});

	it("keeps the slowest speed, and lists the text", async () => {
		const meta = await add("one two three");
		await store.setTextSpeed(meta.id, 50);
		expect((await store.list()).map((each) => each.wpm)).toEqual([50]);
	});

	it("refuses a speed outside the reader's range", async () => {
		const meta = await add("one two three");
		for (const wpm of [49, 1601, 300.5, Number.NaN, Number.POSITIVE_INFINITY])
			await expect(store.setTextSpeed(meta.id, wpm)).rejects.toMatchObject({
				code: "invalid-argument",
			});
		expect((await store.get(meta.id))?.wpm).toBeUndefined();
	});

	it("keeps a later change over a recovered one that comes with an earlier time", async () => {
		const meta = await add("one two three");
		clock = 5_000;
		await store.setTextSpeed(meta.id, 450);
		await store.setTextSpeed(meta.id, 300, undefined, {
			changedAt: 4_000,
			recovered: true,
		});
		expect((await store.get(meta.id))?.wpm).toBe(450);
		await store.setTextSpeed(meta.id, 300, undefined, {
			changedAt: 7_000,
			recovered: true,
		});
		expect(await store.get(meta.id)).toMatchObject({
			wpm: 300,
			wpmChangedAt: 7_000,
		});
	});

	it("loads a text stored before Text Speeds as it is", async () => {
		const meta = await add("kept from an older release");
		const raw = await openDB(name, SCHEMA_VERSION);
		const held = await raw.get("documents", meta.id);
		delete held.wpm;
		delete held.wpmChangedAt;
		await raw.put("documents", held);
		raw.close();
		expect((await store.list()).map((each) => each.id)).toEqual([meta.id]);
		const loaded = await store.load(meta.id);
		expect(loaded && textSpeed(loaded.meta)).toBeNull();
		expect((await store.setTextSpeed(meta.id, 350)).wpm).toBe(350);
	});

	it("reaches the open text after Sync gave it a new ID", async () => {
		const meta = await add("open in the reader");
		await port().applyWrites([
			{ kind: "rekey-document", from: meta.id, to: "twin-id" },
		]);
		await store.setTextSpeed(meta.id, 420, meta.contentHash);
		expect(await store.get(meta.id)).toBeNull();
		expect((await store.get("twin-id"))?.wpm).toBe(420);
	});

	it("keeps its speed through a re-key", async () => {
		const meta = await add("open in the reader");
		await store.setTextSpeed(meta.id, 420);
		await port().applyWrites([
			{ kind: "rekey-document", from: meta.id, to: "twin-id" },
		]);
		expect((await store.get("twin-id"))?.wpm).toBe(420);
	});
});

describe("Sync", () => {
	it("sends the speed and its time with the document record", async () => {
		const meta = await add("one two three");
		clock = 5_000;
		await store.setTextSpeed(meta.id, 450);
		const device = await port().readDevice("gen-1");
		const sent = device.documents.find((each) => each.id === meta.id);
		expect(sent).toMatchObject({ wpm: 450, wpmChangedAt: 5_000 });
	});

	it("sends no speed fields for a text whose speed never changed", async () => {
		const meta = await add("one two three");
		const device = await port().readDevice("gen-1");
		const sent = device.documents.find((each) => each.id === meta.id);
		expect(Object.keys(sent ?? {})).not.toContain("wpm");
		expect(Object.keys(sent ?? {})).not.toContain("wpmChangedAt");
	});

	it("takes a speed changed on another device", async () => {
		const meta = await add("one two three");
		await store.setTextSpeed(meta.id, 300);
		await port().applyWrites([
			{
				kind: "update-document",
				document: {
					...(await fromAccount("one two three")),
					id: meta.id,
					wpm: 450,
					wpmChangedAt: 9_000,
				},
			},
		]);
		expect(await store.get(meta.id)).toMatchObject({
			wpm: 450,
			wpmChangedAt: 9_000,
		});
	});

	it("keeps a Text Speed when another device's changes to the text carry none", async () => {
		const meta = await add("one two three");
		await store.setTextSpeed(meta.id, 450);
		const held = await store.get(meta.id);
		// Sync's merge kept the speed held here: the write carries it back.
		await port().applyWrites([
			{
				kind: "update-document",
				document: {
					...(await fromAccount("one two three")),
					id: meta.id,
					title: "Renamed elsewhere",
					titleChangedAt: 800,
					wpm: 450,
					wpmChangedAt: held?.wpmChangedAt,
				},
			},
		]);
		expect(await store.get(meta.id)).toMatchObject({
			title: "Renamed elsewhere",
			wpm: 450,
		});
	});

	it("lists a text from the account with its speed", async () => {
		await port().applyWrites([
			{
				kind: "add-document",
				document: await fromAccount("from elsewhere", {
					wpm: 450,
					wpmChangedAt: 7_000,
				}),
			},
		]);
		expect(await store.get("from-account")).toMatchObject({
			wpm: 450,
			wpmChangedAt: 7_000,
		});
	});

	it("starts a Sync pass when the reader changes it", async () => {
		const reasons: string[] = [];
		const watched = watchWrites(store, (reason) => reasons.push(reason));
		const meta = await add("one two three");
		await watched.setTextSpeed(meta.id, 450);
		expect(reasons).toEqual(["rename"]);
	});
});

describe("a clock ahead of this device's", () => {
	it("never loses a change the reader makes here", async () => {
		const meta = await add("one two three");
		// Another device, its clock far ahead, set the speed.
		await port().applyWrites([
			{
				kind: "update-document",
				document: {
					...(await fromAccount("one two three")),
					id: meta.id,
					wpm: 450,
					wpmChangedAt: 9_000_000,
				},
			},
		]);
		clock = 5_000;
		// The saver passes the time the reader moved the slider.
		const set = await store.setTextSpeed(meta.id, 300, undefined, {
			changedAt: 4_900,
		});
		expect(set).toMatchObject({ wpm: 300, wpmChangedAt: 9_000_001 });
	});

	it("lets an earlier edit from another tab, written later, lose to the later one", async () => {
		const meta = await add("one two three");
		clock = 5_000;
		// Tab B set 400 at 4_500 and wrote it as it closed; tab A's 300, set at 4_000, lands after.
		await store.setTextSpeed(meta.id, 400, undefined, { changedAt: 4_500 });
		await store.setTextSpeed(meta.id, 300, undefined, { changedAt: 4_000 });
		expect(await store.get(meta.id)).toMatchObject({
			wpm: 400,
			wpmChangedAt: 4_500,
		});
		// A later edit still wins.
		await store.setTextSpeed(meta.id, 350, undefined, { changedAt: 4_800 });
		expect((await store.get(meta.id))?.wpm).toBe(350);
	});

	it("lets a change kept from a page that went away lose to a later one", async () => {
		const meta = await add("one two three");
		clock = 5_000;
		await store.setTextSpeed(meta.id, 450);
		await store.setTextSpeed(meta.id, 300, undefined, {
			changedAt: 4_000,
			recovered: true,
		});
		expect(await store.get(meta.id)).toMatchObject({
			wpm: 450,
			wpmChangedAt: 5_000,
		});
	});
});

describe("backups", () => {
	it("carry the speed and its time", async () => {
		const meta = await add("one two three");
		clock = 5_000;
		await store.setTextSpeed(meta.id, 450);
		const made = await createBackup(store, { now: () => clock });
		const file = JSON.parse(await made.blob.text());
		expect(file.version).toBe(BACKUP_VERSION);
		expect(file.documents[0]).toMatchObject({ wpm: 450, wpmChangedAt: 5_000 });
	});

	it("leave both fields out for a text whose speed never changed", async () => {
		await add("one two three");
		const made = await createBackup(store, { now: () => clock });
		const file = JSON.parse(await made.blob.text());
		expect(Object.keys(file.documents[0])).not.toContain("wpm");
		expect(Object.keys(file.documents[0])).not.toContain("wpmChangedAt");
	});

	it("bring the speed back to a new device, and the later one to a copy already there", async () => {
		const meta = await add("one two three");
		const other = await add("four five six");
		clock = 5_000;
		await store.setTextSpeed(meta.id, 450);
		await store.setTextSpeed(other.id, 600);
		const made = await createBackup(store, { now: () => clock });

		const fresh = createLibraryStore({ name: `${name}-fresh` });
		try {
			// This device has the second text, with a later speed of its own.
			await fresh.addDocument({
				document: doc("four five six"),
				title: "A title",
				language: "en",
			});
			const [here] = await fresh.list();
			await fresh.setTextSpeed(here?.id ?? "", 350, undefined, {
				changedAt: 6_000,
			});
			const restored = await restoreBackup(fresh, await made.blob.text());
			expect(restored.ok).toBe(true);
			const after = await fresh.list();
			const speeds = Object.fromEntries(
				after.map((each) => [each.contentHash, textSpeed(each)]),
			);
			expect(speeds).toEqual({
				[meta.contentHash]: 450,
				[other.contentHash]: 350,
			});
		} finally {
			fresh.close();
		}
	});
});

describe("deleting a text", () => {
	it("deletes its speed, and Undo brings it back", async () => {
		const meta = await add("one two three");
		await store.setTextSpeed(meta.id, 450);
		clock = 5_000;
		const removed = await store.deleteDocument(meta.id);
		expect(await store.get(meta.id)).toBeNull();
		clock = 6_000;
		expect(await store.restoreDocument(removed)).toBe(true);
		expect((await store.get(meta.id))?.wpm).toBe(450);
	});
});
