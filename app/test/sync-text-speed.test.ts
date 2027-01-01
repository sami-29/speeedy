import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
	textSpeed,
} from "../src/lib/library/store.ts";
import { downloadTexts, runSync } from "../src/lib/sync/engine.ts";
import { fakeAccount } from "./fake-account.ts";

// A text's speed on every device with Sync on (ticket 143): real Libraries on fake IndexedDB,
// the app's own Sync engine, and one Account's server copy that merges with the Worker's rules.

const ME = "acct-1";
const TEXT: Document = {
	version: 1,
	blocks: [
		{ kind: "paragraph", text: "A text with a speed of its own.", spans: [] },
	],
};
let counter = 0;
let clock = 0;
let account: ReturnType<typeof fakeAccount>;
let opened: LibraryStore[] = [];

/** What an app from before Text Speeds sends: its records know nothing of the speed. */
function withoutSpeeds(body: BodyInit | null | undefined) {
	if (typeof body !== "string") return body;
	const parsed = JSON.parse(body) as {
		documents?: Record<string, unknown>[];
		document?: Record<string, unknown>;
	};
	const strip = (doc: Record<string, unknown>) => {
		const { wpm: _wpm, wpmChangedAt: _at, ...rest } = doc;
		return rest;
	};
	if (parsed.documents) parsed.documents = parsed.documents.map(strip);
	if (parsed.document) parsed.document = strip(parsed.document);
	return JSON.stringify(parsed);
}

/** One device of the Account. `older`: it runs an app from before Text Speeds. */
function device(options: { older?: boolean } = {}) {
	const store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-speed-sync-${++counter}`,
		now: () => clock,
	});
	opened.push(store);
	let cursor: string | null = null;
	const fetcher: typeof fetch = options.older
		? (input, init) =>
				account.fetcher(input, { ...init, body: withoutSpeeds(init?.body) })
		: account.fetcher;
	return {
		store,
		async sync(pass: { sendHeld?: boolean } = {}) {
			const port = createLibraryPort(store, { now: () => clock });
			const outcome = await runSync({
				port,
				fetcher,
				cursor,
				account: ME,
				...pass,
			});
			if (outcome.status !== "synced") throw new Error(JSON.stringify(outcome));
			cursor = outcome.cursor;
			await downloadTexts({ port, fetcher, account: ME });
			return outcome;
		},
		async speed() {
			const [meta] = await store.list();
			return meta ? textSpeed(meta) : undefined;
		},
		async id() {
			const [meta] = await store.list();
			if (!meta) throw new Error("no text");
			return meta.id;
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

/** A laptop and a phone that both hold one synced text. */
async function synced(phoneOptions: { older?: boolean } = {}) {
	const laptop = device();
	const phone = device(phoneOptions);
	await laptop.store.setSignedIn(ME, 1);
	await phone.store.setSignedIn(ME, 1);
	await laptop.store.addDocument({
		document: TEXT,
		title: "Kept",
		language: "en",
	});
	clock += 60_000;
	await laptop.sync();
	await phone.sync();
	expect(await phone.store.list()).toHaveLength(1);
	return { laptop, phone, id: await laptop.id() };
}

describe("a text's speed across devices", () => {
	it("reaches the other device when one changes it", async () => {
		const { laptop, phone, id } = await synced();
		clock += 1_000;
		await laptop.store.setTextSpeed(id, 450);
		await laptop.sync();
		await phone.sync();
		expect(await phone.speed()).toBe(450);
		expect(account.state.documents[0]).toMatchObject({ wpm: 450 });
	});

	it("settles on the later change when both change it, whichever syncs first", async () => {
		for (const laterFirst of [true, false]) {
			account = fakeAccount(ME);
			const { laptop, phone, id } = await synced();
			clock += 1_000;
			await laptop.store.setTextSpeed(id, 300);
			clock += 1_000;
			await phone.store.setTextSpeed(await phone.id(), 600);
			const order = laterFirst ? [phone, laptop] : [laptop, phone];
			for (const each of [...order, ...order]) await each.sync();
			expect(await laptop.speed(), String(laterFirst)).toBe(600);
			expect(await phone.speed(), String(laterFirst)).toBe(600);
		}
	});

	it("follows the Usual Speed again everywhere when it is cleared later", async () => {
		const { laptop, phone, id } = await synced();
		clock += 1_000;
		await laptop.store.setTextSpeed(id, 450);
		await laptop.sync();
		await phone.sync();
		clock += 1_000;
		await phone.store.setTextSpeed(await phone.id(), null);
		await phone.sync();
		await laptop.sync();
		expect(await laptop.speed()).toBeNull();
		expect(account.state.documents[0]).toMatchObject({ wpm: null });
	});

	it("survives an older app in between, which renames the text without knowing its speed", async () => {
		const { laptop, phone, id } = await synced({ older: true });
		clock += 1_000;
		await laptop.store.setTextSpeed(id, 450);
		await laptop.sync();
		// The older app takes the record with fields it does not know, and syncs on.
		await phone.sync();
		clock += 1_000;
		await phone.store.rename(await phone.id(), "Renamed on the old app");
		await phone.sync();
		await laptop.sync();
		expect(account.state.documents[0]).toMatchObject({
			title: "Renamed on the old app",
			wpm: 450,
		});
		expect(await laptop.store.get(id)).toMatchObject({
			title: "Renamed on the old app",
			wpm: 450,
		});
		// A third device signed in later gets the speed too.
		const tablet = device();
		await tablet.store.setSignedIn(ME, 1);
		await tablet.sync();
		expect(await tablet.speed()).toBe(450);
	});

	it("sends nothing about a text kept on this device only", async () => {
		const laptop = device();
		await laptop.store.setSignedIn(ME, 1);
		const { meta } = await laptop.store.addDocument({
			document: TEXT,
			title: "Private",
			language: "en",
		});
		await laptop.store.setDeviceOnly(meta.id, true);
		clock += 1_000;
		await laptop.store.setTextSpeed(meta.id, 450);
		clock += 60_000;
		await laptop.sync({ sendHeld: true });
		expect(account.state.documents).toEqual([]);
		const sent = JSON.stringify(account.calls);
		expect(sent).not.toContain(meta.id);
		expect(sent).not.toContain(meta.contentHash);
	});

	it("is deleted with the text, and Undo brings it back on both devices", async () => {
		const { laptop, phone, id } = await synced();
		clock += 1_000;
		await laptop.store.setTextSpeed(id, 450);
		await laptop.sync();
		await phone.sync();
		const removed = await laptop.store.deleteDocument(id);
		await laptop.sync({ sendHeld: true });
		expect(account.state.documents).toEqual([]);
		await phone.sync();
		expect(await phone.store.list()).toEqual([]);

		clock += 1_000;
		expect(await laptop.store.restoreDocument(removed)).toBe(true);
		await laptop.sync();
		await laptop.sync();
		await phone.sync();
		expect(await laptop.speed()).toBe(450);
		expect(await phone.speed()).toBe(450);
	});
});
