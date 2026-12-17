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
import { downloadTexts } from "../src/lib/sync/engine.ts";

// Ticket 55: a new or erased device takes the account's list, Positions, Sessions and
// settings in the pass, and the texts afterwards, in the background, newest Position first.

let counter = 0;
let store: LibraryStore;

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

beforeEach(() => {
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-download-${++counter}`,
		now: () => 1_000,
	});
});

afterEach(() => store.close());

const record = async (
	id: string,
	text: string,
	positionChangedAt = 0,
): Promise<SyncDocument> => ({
	id,
	contentHash: await hashDocument(doc(text)),
	language: "en",
	title: `Title ${id}`,
	titleChangedAt: 0,
	languageOverride: null,
	languageOverrideChangedAt: 0,
	position: { block: 0, offset: positionChangedAt > 0 ? 3 : 0 },
	progress: positionChangedAt > 0 ? 0.2 : 0,
	positionChangedAt,
});

/** A Worker that serves each text by ID, and records what was asked for. */
function textServer(texts: Record<string, string>, offlineAfter = Infinity) {
	const asked: string[] = [];
	const fetcher = (async (input: RequestInfo | URL) => {
		if (asked.length >= offlineAfter) throw new TypeError("network down");
		const id = decodeURIComponent(String(input).split("/").pop() ?? "");
		asked.push(id);
		const text = texts[id];
		return text === undefined
			? new Response(JSON.stringify({ error: "not_found" }), { status: 404 })
			: new Response(JSON.stringify(doc(text)), { status: 200 });
	}) as typeof fetch;
	return { fetcher, asked };
}

describe("a document from the account, before its text", () => {
	it("is listed, not yet readable, and named as waiting", async () => {
		const waiting = await record("a", "the account's text", 500);
		await store.applySync([{ kind: "add-document", document: waiting }]);
		const [listed] = await store.list();
		expect(listed).toMatchObject({
			id: "a",
			title: "Title a",
			position: { block: 0, offset: 3 },
			awaitingText: true,
		});
		expect(await store.load("a")).toBeNull();
		expect(
			(await createLibraryPort(store).awaitingText("acct-1")).map((d) => d.id),
		).toEqual(["a"]);
	});

	it("becomes readable when its text arrives, keeping what changed meanwhile", async () => {
		const waiting = await record("a", "the account's text");
		await store.applySync([{ kind: "add-document", document: waiting }]);
		await store.rename("a", "Renamed here");
		expect(
			await store.receiveDocument(waiting, doc("the account's text")),
		).toBe(true);
		const loaded = await store.load("a");
		expect(loaded?.document).toEqual(doc("the account's text"));
		expect(loaded?.meta.title).toBe("Renamed here");
		expect(loaded?.meta.awaitingText).toBeUndefined();
	});

	it("takes its text from an import of the same text", async () => {
		const waiting = await record("a", "the account's text");
		await store.applySync([{ kind: "add-document", document: waiting }]);
		const { meta, duplicate } = await store.addDocument({
			document: doc("the account's text"),
			title: "Imported here",
			language: "en",
		});
		expect(duplicate).toBe(true);
		expect(meta.id).toBe("a");
		expect((await store.load("a"))?.document).toEqual(
			doc("the account's text"),
		);
		expect((await store.get("a"))?.awaitingText).toBeUndefined();
	});

	it("refuses a text whose hash is not the record's", async () => {
		const waiting = await record("a", "the account's text");
		await store.applySync([{ kind: "add-document", document: waiting }]);
		expect(await store.receiveDocument(waiting, doc("something else"))).toBe(
			false,
		);
		expect(await store.load("a")).toBeNull();
	});

	it("is left out of the backup file until its text arrives", async () => {
		await store.applySync([
			{ kind: "add-document", document: await record("a", "text") },
		]);
		const snapshot = await store.backupSnapshot();
		expect(snapshot.documents).toEqual([]);
		expect(snapshot.skipped).toBe(0);
	});
});

// Security review of ticket 55, M1: a text arriving late must not bring back what was deleted.
describe("a text that arrives after its document changed here", () => {
	const listed = async (owner?: string) => {
		const waiting = await record("a", "the account's text");
		await store.applySync([
			{ kind: "add-document", document: waiting },
			...(owner === undefined
				? []
				: [
						{
							kind: "own" as const,
							account: owner,
							documents: ["a"],
							sessions: [],
							dailyGoalChanges: [],
							trainingResults: [],
						},
					]),
		]);
		return waiting;
	};

	it("does not bring back a document deleted meanwhile, and Undo still works", async () => {
		const waiting = await listed("acct-1");
		const port = createLibraryPort(store);
		const removed = await store.deleteDocument("a");
		expect(
			await port.receive(
				waiting,
				JSON.stringify(doc("the account's text")),
				"acct-1",
			),
		).toBe("refused");
		expect(await store.list()).toEqual([]);
		expect(await store.restoreDocument(removed)).toBe(true);
		expect(await store.tombstones()).toEqual([]);
		expect((await store.get("a"))?.awaitingText).toBe(true);
	});

	it("does not bring back one a pass removed meanwhile", async () => {
		const waiting = await listed("acct-1");
		await store.applySync([{ kind: "remove-document", id: "a" }]);
		expect(
			await store.receiveDocument(waiting, doc("the account's text"), "acct-1"),
		).toBe(false);
		expect(await store.list()).toEqual([]);
	});

	it("gives another Account's document no text", async () => {
		const waiting = await listed("acct-other");
		expect(
			await store.receiveDocument(waiting, doc("the account's text"), "acct-1"),
		).toBe(false);
		expect(await store.load("a")).toBeNull();
	});

	it("lists no document whose delete is still waiting here", async () => {
		const waiting = await listed("acct-1");
		await store.deleteDocument("a");
		// Another tab's pass, which read the Library before the document was first listed.
		await store.applySync([{ kind: "add-document", document: waiting }]);
		expect(await store.list()).toEqual([]);
	});
});

describe("downloadTexts", () => {
	it("stops at once when it is cancelled, even with a text in flight", async () => {
		await store.applySync([
			{ kind: "add-document", document: await record("a", "first", 900) },
			{ kind: "add-document", document: await record("b", "second", 100) },
		]);
		const { fetcher, asked } = textServer({ a: "first", b: "second" });
		const cancel = new AbortController();
		const result = await downloadTexts({
			port: createLibraryPort(store),
			fetcher: (async (input: RequestInfo | URL) => {
				const answer = await fetcher(input);
				cancel.abort();
				return answer;
			}) as typeof fetch,
			account: "acct-1",
			signal: cancel.signal,
		});
		expect(asked).toEqual(["a"]);
		expect(result).toEqual({ downloaded: 0, left: 2, stopped: true });
		expect(await store.load("a")).toBeNull();
	});

	it("downloads every waiting text, newest Position first, and counts as it goes", async () => {
		await store.applySync([
			{ kind: "add-document", document: await record("old", "old text", 100) },
			{ kind: "add-document", document: await record("new", "new text", 900) },
			{ kind: "add-document", document: await record("never", "unread", 0) },
		]);
		const { fetcher, asked } = textServer({
			old: "old text",
			new: "new text",
			never: "unread",
		});
		const progress: string[] = [];
		const result = await downloadTexts({
			port: createLibraryPort(store),
			fetcher,
			account: "acct-1",
			onProgress: ({ done, total }) => progress.push(`${done}/${total}`),
		});
		expect(asked).toEqual(["new", "old", "never"]);
		expect(progress).toEqual(["0/3", "1/3", "2/3", "3/3"]);
		expect(result).toEqual({ downloaded: 3, left: 0, stopped: false });
		expect(await createLibraryPort(store).awaitingText("acct-1")).toEqual([]);
		expect((await store.load("old"))?.document).toEqual(doc("old text"));
	});

	it("stops when the device goes offline, leaving the rest for the next time", async () => {
		await store.applySync([
			{ kind: "add-document", document: await record("a", "first", 900) },
			{ kind: "add-document", document: await record("b", "second", 100) },
		]);
		const { fetcher } = textServer({ a: "first", b: "second" }, 1);
		const result = await downloadTexts({
			port: createLibraryPort(store),
			fetcher,
			account: "acct-1",
		});
		expect(result).toEqual({ downloaded: 1, left: 1, stopped: true });
		expect(
			(await createLibraryPort(store).awaitingText("acct-1")).map((d) => d.id),
		).toEqual(["b"]);
	});

	it("goes past a text the account no longer serves", async () => {
		await store.applySync([
			{ kind: "add-document", document: await record("gone", "gone", 900) },
			{ kind: "add-document", document: await record("here", "here", 100) },
		]);
		const { fetcher } = textServer({ here: "here" });
		const result = await downloadTexts({
			port: createLibraryPort(store),
			fetcher,
			account: "acct-1",
		});
		expect(result).toEqual({ downloaded: 1, left: 1, stopped: false });
		expect((await store.load("here"))?.document).toEqual(doc("here"));
	});

	it("fetches only the one document asked for", async () => {
		await store.applySync([
			{ kind: "add-document", document: await record("a", "first", 900) },
			{ kind: "add-document", document: await record("b", "second", 100) },
		]);
		const { fetcher, asked } = textServer({ a: "first", b: "second" });
		const result = await downloadTexts({
			port: createLibraryPort(store),
			fetcher,
			account: "acct-1",
			only: "b",
		});
		expect(asked).toEqual(["b"]);
		expect(result).toEqual({ downloaded: 1, left: 0, stopped: false });
	});
});
