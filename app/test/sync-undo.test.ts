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
import { downloadTexts, runSync } from "../src/lib/sync/engine.ts";
import { fakeAccount } from "./fake-account.ts";

// Undo must bring a deleted document back on every device, whether or not its delete had
// already reached the account (security review of ticket 55, H1).

const ME = "acct-1";
const TEXT: Document = {
	version: 1,
	blocks: [{ kind: "paragraph", text: "Deleted by mistake.", spans: [] }],
};
let counter = 0;
let clock = 0;
let account: ReturnType<typeof fakeAccount>;
let opened: LibraryStore[] = [];

/** One device of the Account: its Library, and a pass with the texts it lists. */
function device() {
	const store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-undo-${++counter}`,
		now: () => clock,
	});
	opened.push(store);
	let cursor: string | null = null;
	return {
		store,
		async sync(options: { sendHeld?: boolean } = {}) {
			const port = createLibraryPort(store, { now: () => clock });
			const { fetcher } = account;
			const outcome = await runSync({
				port,
				fetcher,
				cursor,
				account: ME,
				...options,
			});
			if (outcome.status !== "synced") throw new Error(JSON.stringify(outcome));
			cursor = outcome.cursor;
			await downloadTexts({ port, fetcher, account: ME });
			return outcome;
		},
		/** The texts this device can open. */
		async texts() {
			const loaded = await Promise.all(
				(await store.list()).map((meta) => store.load(meta.id)),
			);
			return loaded.map((each) => each?.document ?? null);
		},
	};
}

beforeEach(() => {
	clock = 100_000;
	account = fakeAccount(ME);
});
afterEach(() => {
	for (const store of opened) store.close();
	opened = [];
});

/** A laptop and a phone that both hold one synced document. */
async function synced() {
	const laptop = device();
	const phone = device();
	await laptop.store.setSignedIn(ME, 1);
	await phone.store.setSignedIn(ME, 1);
	const { meta } = await laptop.store.addDocument({
		document: TEXT,
		title: "Kept",
		language: "en",
	});
	clock += 60_000;
	await laptop.sync();
	await phone.sync();
	expect(await phone.texts()).toEqual([TEXT]);
	return { laptop, phone, id: meta.id };
}

describe("Undo after the delete reached the account", () => {
	it("keeps the document: delete, hide, show, Undo, two passes", async () => {
		const { laptop, phone, id } = await synced();
		await laptop.store.savePosition(id, { block: 0, offset: 3 }, 0.5);
		const removed = await laptop.store.deleteDocument(id);
		// The page hides: the delete goes up at once. The other device hears of it.
		await laptop.sync({ sendHeld: true });
		expect(account.state.documents).toEqual([]);
		await phone.sync();
		expect(await phone.texts()).toEqual([]);

		clock += 1_000;
		expect(await laptop.store.restoreDocument(removed)).toBe(true);
		await laptop.sync();
		await laptop.sync();
		await phone.sync();
		expect(await laptop.texts()).toEqual([TEXT]);
		expect(await phone.texts()).toEqual([TEXT]);
		expect((await phone.store.list())[0]?.position).toEqual({
			block: 0,
			offset: 3,
		});
	});

	it("keeps it when the clock has not moved since the delete", async () => {
		const { laptop, id } = await synced();
		const removed = await laptop.store.deleteDocument(id);
		await laptop.sync({ sendHeld: true });
		await laptop.store.restoreDocument(removed);
		await laptop.sync();
		await laptop.sync();
		expect(await laptop.texts()).toEqual([TEXT]);
	});

	it("keeps it when Undo lands while the delete is on its way", async () => {
		const { laptop, id } = await synced();
		const removed = await laptop.store.deleteDocument(id);
		account.onCall(async (call) => {
			if (call.path !== "push") return;
			account.onCall(() => undefined);
			clock += 1_000;
			await laptop.store.restoreDocument(removed);
		});
		await laptop.sync({ sendHeld: true });
		await laptop.sync();
		await laptop.sync();
		expect(await laptop.texts()).toEqual([TEXT]);
		expect(account.state.documents).toHaveLength(1);
	});

	it("still lets a later delete win over an earlier Undo", async () => {
		const { laptop, phone, id } = await synced();
		const removed = await laptop.store.deleteDocument(id);
		clock += 1_000;
		await laptop.store.restoreDocument(removed);
		clock += 10_000;
		await phone.store.deleteDocument(id);
		clock += UNDO_MS;
		await phone.sync();
		await laptop.sync();
		expect(await laptop.texts()).toEqual([]);
	});
});

describe("Undo when the document is listed here again", () => {
	it("puts the text back on the account's copy with the same ID", async () => {
		const { laptop, id } = await synced();
		await laptop.store.savePosition(id, { block: 0, offset: 3 }, 0.5);
		const removed = await laptop.store.deleteDocument(id);
		// Another tab cleared the delete and listed the account's copy again.
		await laptop.store.applySync([
			{ kind: "drop-tombstone", id },
			{
				kind: "add-document",
				document: { ...account.state.documents[0], title: "Kept" } as never,
			},
		]);
		expect((await laptop.store.list())[0]?.awaitingText).toBe(true);
		expect(await laptop.store.restoreDocument(removed)).toBe(true);
		expect(await laptop.texts()).toEqual([TEXT]);
		expect((await laptop.store.get(id))?.position).toEqual({
			block: 0,
			offset: 3,
		});
		expect(await laptop.store.tombstones()).toEqual([]);
		await laptop.sync();
		await laptop.sync();
		expect(await laptop.texts()).toEqual([TEXT]);
	});

	it("keeps the copy already downloaded, and clears the delete", async () => {
		const { laptop, id } = await synced();
		const removed = await laptop.store.deleteDocument(id);
		await laptop.store.applySync([
			{ kind: "drop-tombstone", id },
			{ kind: "add-document", document: account.state.documents[0] as never },
		]);
		await laptop.store.receiveDocument(
			account.state.documents[0] as never,
			TEXT,
			ME,
		);
		expect(await laptop.store.restoreDocument(removed)).toBe(true);
		expect(await laptop.texts()).toEqual([TEXT]);
	});
});

describe("the Undo deadline on the delete itself", () => {
	it("holds a delete made while a pass was still pulling", async () => {
		const { laptop, id } = await synced();
		let removed:
			| Awaited<ReturnType<LibraryStore["deleteDocument"]>>
			| undefined;
		account.onCall(async (call) => {
			if (call.path === "pull" && !removed)
				removed = await laptop.store.deleteDocument(id);
		});
		const outcome = await laptop.sync();
		expect(account.state.documents.map((doc) => doc.id)).toEqual([id]);
		// The pass that can send it is due when Undo runs out.
		expect(outcome.holdLeftMs).toBe(UNDO_MS);
		// Nor does the pass list the document again while the reader can still undo.
		expect(await laptop.store.list()).toEqual([]);
		if (!removed) throw new Error("not deleted");
		await laptop.store.restoreDocument(removed);
		await laptop.sync();
		expect(await laptop.texts()).toEqual([TEXT]);
		expect(account.state.tombstones).toEqual([]);
	});

	it("holds it for another tab, a re-run or a restart, then sends it", async () => {
		const { laptop, id } = await synced();
		await laptop.store.deleteDocument(id);
		clock += UNDO_MS - 1;
		await laptop.sync();
		expect(account.state.tombstones).toEqual([]);
		expect(await laptop.store.tombstones()).toHaveLength(1);
		clock += 1;
		await laptop.sync();
		expect(account.state.tombstones.map((each) => each.id)).toEqual([id]);
		// The deadline is the device's business.
		expect(account.state.tombstones[0]).not.toHaveProperty("undoUntil");
		expect(await laptop.store.tombstones()).toEqual([]);
	});
});
