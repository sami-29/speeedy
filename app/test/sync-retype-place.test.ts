import "fake-indexeddb/auto";
import {
	type Document,
	isDeletedRetypePlace,
	retypePlaceKey,
} from "@speeedy/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
	UNDO_MS,
} from "../src/lib/library/store.ts";
import { memoryRetypeStore } from "../src/lib/retype/store.ts";
import {
	saveLocalPlace,
	syncingRetype,
	takeSyncedRetypePlaces,
} from "../src/lib/retype/sync.ts";
import { downloadTexts, runSync } from "../src/lib/sync/engine.ts";
import { fakeAccount } from "./fake-account.ts";

// Retype typing places across two devices of one Account (ticket 124): real Libraries on
// fake IndexedDB, the app's Sync engine, and one Account's server copy that merges with the
// Worker's rules.

const ME = "acct-1";
const TEXT: Document = {
	version: 1,
	blocks: [
		{
			kind: "paragraph",
			text: "A text to type out on every device.",
			spans: [],
		},
	],
};

let counter = 0;
let clock = 100_000;
let account: ReturnType<typeof fakeAccount>;
let opened: LibraryStore[] = [];

function device() {
	const raw = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-retype-place-${++counter}`,
		now: () => clock,
	});
	const retype = memoryRetypeStore({ now: () => clock });
	const store = syncingRetype(raw, { retype: () => retype });
	opened.push(raw);
	let cursor: string | null = null;
	const port = () => createLibraryPort(store, { now: () => clock });
	return {
		store,
		retype,
		async sync(options: { sendHeld?: boolean } = {}) {
			const outcome = await runSync({
				port: port(),
				fetcher: account.fetcher,
				cursor,
				account: ME,
				...options,
			});
			if (outcome.status !== "synced") throw new Error(JSON.stringify(outcome));
			cursor = outcome.cursor;
			await downloadTexts({
				port: port(),
				fetcher: account.fetcher,
				account: ME,
			});
			await takeSyncedRetypePlaces(store, retype, { now: () => clock });
			return outcome;
		},
		async add(text: Document = TEXT) {
			const { meta } = await store.addDocument({
				document: text,
				title: "Typed text",
				language: "en",
			});
			return meta;
		},
		async id() {
			const [meta] = await store.list();
			if (!meta) throw new Error("no document");
			return meta.id;
		},
		async place(hash: string) {
			return retype.getPlace(hash);
		},
		async savePlace(hash: string, offset: number, finishedWords = 2) {
			return saveLocalPlace(store, retype, hash, { offset, finishedWords });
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

async function synced() {
	const laptop = device();
	const phone = device();
	await laptop.store.setSignedIn(ME, 1);
	await phone.store.setSignedIn(ME, 1);
	const meta = await laptop.add();
	await laptop.sync({ sendHeld: true });
	await phone.sync();
	expect(await phone.store.list()).toHaveLength(1);
	return { laptop, phone, id: meta.id, hash: meta.contentHash };
}

describe("a typing place across two devices", () => {
	it("moving on: a place saved on one device continues on the other", async () => {
		const { laptop, phone, id, hash } = await synced();
		clock += 1_000;
		await laptop.savePlace(hash, 12, 3);
		await laptop.sync();
		await phone.sync();
		expect(await phone.place(hash)).toMatchObject({
			offset: 12,
			finishedWords: 3,
		});

		clock += 1_000;
		const phoneId = await phone.id();
		expect(phoneId).toBe(id);
		await phone.savePlace(hash, 30, 6);
		await phone.sync();
		await laptop.sync();
		expect(await laptop.place(hash)).toMatchObject({
			offset: 30,
			finishedWords: 6,
		});
	});

	it("both changing it: the later change wins on both devices", async () => {
		const { laptop, phone, hash } = await synced();
		clock += 1_000;
		await laptop.savePlace(hash, 10, 2);
		clock += 1_000;
		await phone.savePlace(hash, 20, 4);
		for (const each of [laptop, phone, laptop, phone]) await each.sync();
		expect(await laptop.place(hash)).toMatchObject({
			offset: 20,
			finishedWords: 4,
		});
		expect(await phone.place(hash)).toMatchObject({
			offset: 20,
			finishedWords: 4,
		});
	});

	it("deleting: deleting the text removes the place everywhere, and an old copy does not bring it back", async () => {
		const { laptop, phone, id, hash } = await synced();
		clock += 1_000;
		await laptop.savePlace(hash, 12, 3);
		await laptop.sync();
		await phone.sync();
		expect(await phone.place(hash)).not.toBeNull();

		// The phone changes the place while offline, earlier than the laptop's delete.
		clock += 10;
		await phone.savePlace(hash, 20, 4);
		clock += 10_000;
		await laptop.store.deleteDocument(id);
		clock += UNDO_MS + 1;
		await laptop.sync({ sendHeld: true });
		expect(
			isDeletedRetypePlace(account.state.settings[retypePlaceKey(hash)]?.value),
		).toBe(true);

		// The phone comes back with its older copy: the delete still wins.
		await phone.sync();
		expect(account.state.documents).toEqual([]);
		expect(await phone.place(hash)).toBeNull();

		// Adding the same text again later starts fresh, not blocked by the old delete.
		clock += 1_000;
		const again = await laptop.add();
		expect(again.contentHash).toBe(hash);
		await laptop.savePlace(hash, 4, 1);
		await laptop.sync({ sendHeld: true });
		await phone.sync();
		expect(await laptop.place(hash)).toMatchObject({
			offset: 4,
			finishedWords: 1,
		});
		expect(await phone.place(hash)).toMatchObject({
			offset: 4,
			finishedWords: 1,
		});
	});

	it("device-only: a document kept on this device only never sends its place", async () => {
		const laptop = device();
		await laptop.store.setSignedIn(ME, 1);
		const meta = await laptop.add();
		await laptop.store.setDeviceOnly(meta.id, true);
		clock += 1_000;
		await laptop.savePlace(meta.contentHash, 8, 2);
		await laptop.sync({ sendHeld: true });
		expect(await laptop.store.settings()).toEqual({});
		expect(JSON.stringify(account.calls)).not.toContain(meta.contentHash);
		expect(account.state.documents).toEqual([]);
	});

	it("device-only: turning it on before any sync never sends the text's hash", async () => {
		const laptop = device();
		await laptop.store.setSignedIn(ME, 1);
		const meta = await laptop.add();
		clock += 1_000;
		await laptop.savePlace(meta.contentHash, 8, 2);
		await laptop.store.setDeviceOnly(meta.id, true);
		await laptop.sync({ sendHeld: true });
		expect(account.state.documents).toEqual([]);
		expect(account.state.settings).toEqual({});
		expect(JSON.stringify(account.calls)).not.toContain(meta.contentHash);
	});

	it("device-only: turning it on for a synced text removes its place from the server", async () => {
		const { laptop, phone, id, hash } = await synced();
		clock += 1_000;
		await laptop.savePlace(hash, 12, 3);
		await laptop.sync();
		await phone.sync();
		expect(account.state.settings[retypePlaceKey(hash)]?.value).toEqual({
			offset: 12,
			finishedWords: 3,
		});

		clock += 1_000;
		await laptop.store.setDeviceOnly(id, true);
		await laptop.sync({ sendHeld: true });
		expect(account.state.documents).toEqual([]);
		expect(
			isDeletedRetypePlace(account.state.settings[retypePlaceKey(hash)]?.value),
		).toBe(true);

		await phone.sync();
		expect(await phone.store.list()).toEqual([]);
		expect(await phone.place(hash)).toBeNull();
		// The laptop keeps the place locally for the device-only text.
		expect(await laptop.place(hash)).toMatchObject({ offset: 12 });
	});
});
