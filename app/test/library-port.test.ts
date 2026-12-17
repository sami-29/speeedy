import "fake-indexeddb/auto";
import { type Document, hashDocument } from "@speeedy/contracts";
import { type SyncDocument, syncDevice } from "@speeedy/sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	IMPORT_HOLD_MS,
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
				holdUntil: 1_000 + IMPORT_HOLD_MS,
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
			{
				id: meta.id,
				contentHash: meta.contentHash,
				deletedAt: 1_000,
				undoUntil: 6_000,
			},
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
		await port().applyWrites([{ kind: "add-document", document }]);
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
		await port().applyWrites([{ kind: "add-document", document }]);
		await port().receive(document, JSON.stringify(doc("something else")));
		expect(await store.load("from-account")).toBeNull();
	});

	it("refuses a downloaded text that is not a document", async () => {
		const document = await synced("anything");
		await port().applyWrites([{ kind: "add-document", document }]);
		await port().receive(document, "not json at all");
		expect(await store.load("from-account")).toBeNull();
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

	it("lands a Position on the text the reader opened when the account's other text took its old ID (L1)", async () => {
		const opened = await add("open in the reader");
		// The account holds this ID with another text: this one moves off it, that one comes down.
		await port().applyWrites([
			{ kind: "rekey-document", from: opened.id, to: "fresh-id" },
		]);
		const theirs = { ...(await synced("the account's text")), id: opened.id };
		await port().applyWrites([{ kind: "add-document", document: theirs }]);
		expect(await store.receiveDocument(theirs, doc("the account's text"))).toBe(
			true,
		);

		await store.savePosition(
			opened.id,
			{ block: 0, offset: 2 },
			0.5,
			opened.contentHash,
		);
		expect((await store.get("fresh-id"))?.position).toEqual({
			block: 0,
			offset: 2,
		});
		expect((await store.get(opened.id))?.position).toEqual({
			block: 0,
			offset: 0,
		});

		// Opened afresh, the account's text keeps its own Positions.
		await store.savePosition(
			opened.id,
			{ block: 0, offset: 4 },
			0.25,
			theirs.contentHash,
		);
		expect((await store.get(opened.id))?.position).toEqual({
			block: 0,
			offset: 4,
		});
		expect((await store.get("fresh-id"))?.position).toEqual({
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

	it("lists the document now and leaves its text to the download (ticket 55)", async () => {
		await port().applyWrites([
			{ kind: "add-document", document: await synced("not here yet") },
		]);
		// The card says "Not downloaded yet" until the background download brings the text.
		expect(await store.get("from-account")).toMatchObject({
			awaitingText: true,
		});
		expect(await store.load("from-account")).toBeNull();
	});
});

describe("a new import's hold (security review of issue 110, H2)", () => {
	const emptyAccount = {
		generation: "gen-1",
		documents: [],
		tombstones: [],
		sessions: [],
		settings: {},
		dailyGoalChanges: [],
		trainingResults: [],
	};
	const uploadsAt = async (now: number, sendHeld = false) => {
		const result = syncDevice({
			device: await port().readDevice(null),
			server: emptyAccount,
			now,
			newId: () => "fresh",
			sendHeld,
		});
		if (result.status !== "synced") throw new Error(result.status);
		return result.push.uploads;
	};

	it("keeps an import made before Sync started out of the first pass, until its hold ends", async () => {
		const meta = await add("imported at launch");
		expect(await uploadsAt(1_000)).toEqual([]);
		expect(await uploadsAt(1_000 + IMPORT_HOLD_MS - 1)).toEqual([]);
		expect(await uploadsAt(1_000 + IMPORT_HOLD_MS)).toEqual([meta.id]);
	});

	it("sends it at once in the pass the page sends as it goes away", async () => {
		const meta = await add("imported, then the tab closed");
		expect(await uploadsAt(1_000, true)).toEqual([meta.id]);
	});

	it("holds a document a backup restore brings in, but not one it merges", async () => {
		const here = await add("already here");
		clock = 5_000;
		await store.restore(({ documents }) => ({
			documents: [
				{ meta: { ...documents[0], title: "Renamed by the file" } },
				{
					meta: {
						...documents[0],
						id: "from-file",
						contentHash: "file-hash",
						holdUntil: undefined,
					},
					document: doc("from the file"),
				},
			],
			sessions: [],
			settings: [],
			dailyGoalChanges: [],
			trainingResults: [],
		}));
		expect((await store.get("from-file"))?.holdUntil).toBe(
			5_000 + IMPORT_HOLD_MS,
		);
		expect((await store.get(here.id))?.holdUntil).toBe(1_000 + IMPORT_HOLD_MS);
	});
});

describe("the Account that owns each record (issue 112)", () => {
	const makeOne = async () => {
		const meta = await add("A text");
		await store.addSession({
			documentId: meta.id,
			date: "2026-12-12",
			startedAt: 10,
			activeMs: 1,
			wordsRead: 1,
			wpm: 60,
		});
		await store.setDailyGoal({ minutes: 10, effectiveDate: "2026-12-12" });
		await store.addTrainingResult({ kind: "orp", scores: { accuracy: 1 } });
	};
	const owners = async () => {
		const device = await port().readDevice(null);
		return [
			...device.documents,
			...device.sessions,
			...device.dailyGoalChanges,
			...device.trainingResults,
		].map((each) => each.owner);
	};

	it("stamps every new record with the Account signed in on this device", async () => {
		await store.setSignedIn("acct-a");
		await makeOne();
		expect(await owners()).toEqual(["acct-a", "acct-a", "acct-a", "acct-a"]);
	});

	it("leaves a record made signed out without an owner", async () => {
		await store.setSignedIn("acct-a");
		await store.setSignedIn(null);
		await makeOne();
		expect(await owners()).toEqual([
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});

	it("stamps who kept a document on this device only, and a delete with who made it (Gate M2, L3)", async () => {
		await store.setSignedIn("acct-a");
		const kept = await add("kept by A");
		const gone = await add("deleted by A");
		await store.setDeviceOnly(kept.id, true);
		await store.deleteDocument(gone.id);
		const asA = await port().readDevice(null);
		expect(asA.documents).toEqual([
			expect.objectContaining({ id: kept.id, deviceOnlyBy: "acct-a" }),
		]);
		expect(asA.tombstones).toEqual([
			expect.objectContaining({ id: gone.id, owner: "acct-a" }),
		]);

		await store.setSignedIn(null);
		await store.setDeviceOnly(kept.id, false);
		await store.setDeviceOnly(kept.id, true);
		const signedOut = (await port().readDevice(null)).documents[0];
		expect(signedOut).toMatchObject({ deviceOnly: true });
		expect(signedOut).not.toHaveProperty("deviceOnlyBy");
	});

	it("stamps Keep's device-only with the Account that answered", async () => {
		const kept = await add("kept at First sync");
		await port().applyWrites([
			{ kind: "set-device-only", id: kept.id, at: 700, by: "acct-b" },
		]);
		expect(await store.get(kept.id)).toMatchObject({
			deviceOnly: true,
			deviceOnlyChangedAt: 700,
			deviceOnlyBy: "acct-b",
		});
	});

	it("ignores a sign-in reading older than the one it holds (Gate L1)", async () => {
		// Every reading was taken before now.
		clock = 3_000;
		await store.setSignedIn("acct-b", 2_000);
		// A slow answer from a gate read before B's.
		await store.setSignedIn("acct-a", 1_500);
		await makeOne();
		expect(await owners()).toEqual(["acct-b", "acct-b", "acct-b", "acct-b"]);
		// It still counts as an Account this device has known.
		expect(await store.accountsSeen()).toEqual(["acct-b", "acct-a"]);
		// A later signed-out reading wins.
		await store.setSignedIn(null, 2_500);
		await store.setSignedIn("acct-b", 2_400);
		const late = await store.addTrainingResult({ kind: "orp", scores: {} });
		expect(late).not.toHaveProperty("owner");
	});

	it("gives a document from the account to the Account it was downloaded for", async () => {
		const record = await synced("From B's account");
		await port().applyWrites([{ kind: "add-document", document: record }]);
		await port().receive(
			record,
			JSON.stringify(doc("From B's account")),
			"acct-b",
		);
		expect((await port().readDevice(null)).documents).toEqual([
			expect.objectContaining({ id: "from-account", owner: "acct-b" }),
		]);
	});
});

describe("who is signed in, after the clock went backwards (issue 113, N1)", () => {
	const stampOfNext = async () => {
		await store.addTrainingResult({ kind: "orp", scores: { accuracy: 1 } });
		const results = await store.trainingResults();
		return results.at(-1)?.owner;
	};

	it("takes a new reading over one held from the future", async () => {
		clock = 900_000;
		await store.setSignedIn("acct-a", clock);
		// The clock is put right: every reading from now on is earlier than the held one.
		clock = 1_000;
		await store.setSignedIn("acct-b", clock);
		expect(await stampOfNext()).toBe("acct-b");
		clock = 1_100;
		await store.setSignedIn(null, clock);
		expect(await stampOfNext()).toBeUndefined();
	});

	it("still ignores a reading older than the one held", async () => {
		clock = 2_000;
		await store.setSignedIn("acct-b", 2_000);
		await store.setSignedIn("acct-a", 1_500);
		expect(await stampOfNext()).toBe("acct-b");
	});
});

describe("a setting belongs to the Account that changed it (issue 110)", () => {
	it("stamps a setting changed signed in, and not one changed signed out", async () => {
		await store.setSignedIn("acct-a");
		await store.setSetting("libraryLineHidden", true);
		expect((await port().readDevice(null)).settings).toEqual({
			libraryLineHidden: { value: true, changedAt: 1_000, owner: "acct-a" },
		});
		await store.setSignedIn(null);
		await store.setSetting("libraryLineHidden", false);
		expect((await port().readDevice(null)).settings).toEqual({
			libraryLineHidden: { value: false, changedAt: 1_000 },
		});
	});

	it("keeps who owns a setting, and that it stays here, as Sync writes it", async () => {
		await port().applyWrites([
			{
				kind: "put-setting",
				key: "libraryLineHidden",
				entry: { value: true, changedAt: 700, owner: "acct-b" },
			},
			{
				kind: "put-setting",
				key: "other",
				entry: { value: 1, changedAt: 800, localOnly: true },
			},
		]);
		expect((await port().readDevice(null)).settings).toEqual({
			libraryLineHidden: { value: true, changedAt: 700, owner: "acct-b" },
			other: { value: 1, changedAt: 800, localOnly: true },
		});
	});
});
