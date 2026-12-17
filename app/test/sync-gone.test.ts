import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
	UNDO_MS,
} from "../src/lib/library/store.ts";
import { runSync } from "../src/lib/sync/engine.ts";
import { fakeAccount } from "./fake-account.ts";

// Deleting an entry that says "Text no longer available" clears it from this device only: the
// account may hold the document again by now (security review of ticket 56, M1).

const ME = "acct-1";
const TEXT: Document = {
	version: 1,
	blocks: [{ kind: "paragraph", text: "The only copy.", spans: [] }],
};
let counter = 0;
let clock = 0;
let store: LibraryStore;
let account: ReturnType<typeof fakeAccount>;

const pass = () =>
	runSync({
		port: createLibraryPort(store, { now: () => clock }),
		fetcher: account.fetcher,
		cursor: `${account.state.generation}.1`,
		account: ME,
	});

/** X is listed here, its text never arrived, and the server copy is wiped. */
beforeEach(async () => {
	clock = 100_000;
	account = fakeAccount(ME);
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-gone-${++counter}`,
		now: () => clock,
	});
	await store.setSignedIn(ME, 1);
	await account.hold("x", TEXT);
	await pass();
	account.wipe();
	await pass();
	expect((await store.get("x"))?.textGone).toBe(true);
});
afterEach(() => store.close());

describe("deleting an entry whose text is gone", () => {
	it("leaves the document alone in an account that holds it again", async () => {
		// Another device uploads it again before this one hears of it.
		await account.hold("x", TEXT);
		await store.deleteDocument("x");
		expect(await store.tombstones()).toEqual([]);
		clock += UNDO_MS;
		expect((await pass()).status).toBe("synced");
		expect(account.state.documents.map((doc) => doc.id)).toEqual(["x"]);
		expect(account.state.tombstones).toEqual([]);
		// The account has it, so it is listed here again, with its text to download.
		expect(await store.get("x")).toMatchObject({ awaitingText: true });
		expect(await store.get("x")).not.toHaveProperty("textGone");
	});

	it("clears it for good when no one has the text, and can be undone", async () => {
		const removed = await store.deleteDocument("x");
		clock += UNDO_MS;
		await pass();
		expect(await store.list()).toEqual([]);
		expect(await store.restoreDocument(removed)).toBe(true);
		expect(await store.get("x")).toMatchObject({ textGone: true });
	});

	it("keeps the account's copy when it was listed again before Undo", async () => {
		await account.hold("x", TEXT);
		const removed = await store.deleteDocument("x");
		await pass();
		expect(await store.restoreDocument(removed)).toBe(true);
		expect(await store.get("x")).toMatchObject({ awaitingText: true });
		expect(await store.get("x")).not.toHaveProperty("textGone");
		await pass();
		expect(account.state.documents.map((doc) => doc.id)).toEqual(["x"]);
	});
});
