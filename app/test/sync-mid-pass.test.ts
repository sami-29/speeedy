import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { runSync } from "../src/lib/sync/engine.ts";
import { fakeAccount } from "./fake-account.ts";

// A pass reads the Library once and then takes a while. What the reader keeps on this device
// only, deletes or undoes meanwhile must still count (security review of ticket 55, M2).

const ME = "acct-1";
let counter = 0;
let clock = 0;
let store: LibraryStore;
let account: ReturnType<typeof fakeAccount>;

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

const pass = () =>
	runSync({
		port: createLibraryPort(store, { now: () => clock }),
		fetcher: account.fetcher,
		cursor: "gen-1.1",
		account: ME,
	});

/** Two documents, each with a Session, and the order their texts go up in. */
async function two() {
	for (const text of ["one", "two"]) {
		const { meta } = await store.addDocument({
			document: doc(text),
			title: text,
			language: "en",
		});
		await store.addSession({
			documentId: meta.id,
			date: "2026-12-10",
			startedAt: 1,
			activeMs: 1_000,
			wordsRead: 5,
			wpm: 300,
		} as Parameters<LibraryStore["addSession"]>[0]);
	}
	clock += 60_000;
	const [first, second] = (await store.list()).map((meta) => meta.id).sort();
	return { first: first as string, second: second as string };
}

/** Runs `change` once, when `path` is first called for `id` (any, without one). */
function meanwhile(
	method: string,
	path: string,
	change: () => Promise<unknown>,
	id?: string,
) {
	account.onCall(async (call) => {
		if (call.method !== method || call.path !== path) return;
		if (id !== undefined && call.id !== id) return;
		account.onCall(() => undefined);
		clock += 1_000;
		await change();
	});
}

const sent = (path: string) =>
	account.calls.filter((call) => call.path === path);
const pushedSessions = () =>
	sent("push").flatMap((call) => call.body?.sessions ?? []);

beforeEach(async () => {
	clock = 100_000;
	account = fakeAccount(ME);
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-mid-pass-${++counter}`,
		now: () => clock,
	});
	await store.setSignedIn(ME, 1);
});
afterEach(() => store.close());

describe("a document kept on this device only during a pass", () => {
	it("is not announced, uploaded or pushed, nor are its Sessions", async () => {
		const { first, second } = await two();
		meanwhile("PUT", "documents", () => store.setDeviceOnly(second, true));
		expect(await pass()).toMatchObject({ status: "synced", uploaded: 1 });
		expect(sent("announce")).toHaveLength(1);
		expect(
			sent("documents").map((call) => `${call.method} ${call.id}`),
		).toEqual([`PUT ${first}`]);
		expect(account.state.documents.map((each) => each.id)).toEqual([first]);
		expect(pushedSessions().map((each) => each.documentId)).toEqual([first]);
	});

	it("is not uploaded once announced", async () => {
		const { first } = await two();
		meanwhile("POST", "announce", () => store.setDeviceOnly(first, true));
		await pass();
		expect(sent("documents").map((call) => call.id)).not.toContain(first);
		expect(account.state.documents).toHaveLength(1);
	});

	it("leaves the account again when its upload was already under way", async () => {
		const { first } = await two();
		meanwhile("PUT", "documents", () => store.setDeviceOnly(first, true));
		const outcome = await pass();
		expect(account.state.documents.map((each) => each.id)).not.toContain(first);
		expect(account.state.sessions.map((each) => each.documentId)).not.toContain(
			first,
		);
		if (outcome.status !== "synced") throw new Error("not synced");
		expect(outcome.server.documents).toEqual(account.state.documents);
		// And it is still here.
		expect(await store.load(first)).not.toBeNull();
	});

	it("stays on this device when another one deleted it and this pass was about to", async () => {
		const { first, second } = await two();
		await pass();
		account.drop(first, clock + 1);
		await store.rename(second, "So that there is a push");
		meanwhile("POST", "push", () => store.setDeviceOnly(first, true));
		await pass();
		expect(await store.load(first)).not.toBeNull();
	});

	it("sends nothing of another Account's, when it became theirs meanwhile", async () => {
		const { first, second } = await two();
		meanwhile("PUT", "documents", () =>
			store.applySync([
				{
					kind: "own",
					account: "acct-other",
					documents: [second],
					sessions: [],
					dailyGoalChanges: [],
					trainingResults: [],
				},
			]),
		);
		await pass();
		expect(account.state.documents.map((each) => each.id)).toEqual([first]);
		expect((await store.get(second))?.owner).toBe("acct-other");
	});

	it("does not become the Account's own when it never reached the account", async () => {
		await store.setSignedIn(null);
		const { second } = await two();
		clock += 1;
		await store.setSignedIn(ME);
		meanwhile("PUT", "documents", () => store.setDeviceOnly(second, true));
		await pass();
		expect(await store.get(second)).not.toHaveProperty("owner");
	});
});

describe("a delete during a pass", () => {
	it("stops the document going up", async () => {
		const { second } = await two();
		meanwhile("PUT", "documents", () => store.deleteDocument(second));
		await pass();
		expect(account.state.documents.map((each) => each.id)).not.toContain(
			second,
		);
		expect(sent("announce")).toHaveLength(1);
	});

	it("is not sent once it was undone", async () => {
		const { first } = await two();
		await pass();
		const removed = await store.deleteDocument(first);
		clock += 5_000;
		meanwhile("GET", "pull", async () => undefined);
		const port = createLibraryPort(store, { now: () => clock });
		const read = port.readDevice;
		let reads = 0;
		port.readDevice = async (generation) => {
			const device = await read(generation);
			// Undo lands right after the pass has read the Library.
			if (++reads === 1) await store.restoreDocument(removed);
			return device;
		};
		await runSync({
			port,
			fetcher: account.fetcher,
			cursor: "gen-1.1",
			account: ME,
		});
		expect(account.state.tombstones).toEqual([]);
		expect(account.state.documents).toHaveLength(2);
	});
});

describe("a document uploaded again under a fresh ID", () => {
	it("goes up in the pass that gives it the ID", async () => {
		const { first } = await two();
		await pass();
		account.drop(first, clock);
		clock += 1_000;
		const removed = await store.deleteDocument(first);
		await store.restoreDocument(removed);
		expect(await pass()).toMatchObject({ status: "synced", uploaded: 1 });
		expect(account.state.documents).toHaveLength(2);
	});
});
