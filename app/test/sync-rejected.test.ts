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
import { type Call, fakeAccount } from "./fake-account.ts";

// One document the server will never take is that document's failure: deletes, and everything
// else, still go (security review of ticket 55, M3).

const ME = "acct-1";
let counter = 0;
let clock = 0;
let store: LibraryStore;
let account: ReturnType<typeof fakeAccount>;

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});
const refuse = (status: number, error = "invalid_request") =>
	new Response(JSON.stringify({ error }), { status });

const pass = () =>
	runSync({
		port: createLibraryPort(store, { now: () => clock }),
		fetcher: account.fetcher,
		cursor: "gen-1.1",
		account: ME,
	});

async function add(text: string, title = text) {
	const { meta } = await store.addDocument({
		document: doc(text),
		title,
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
	clock += 60_000;
	return meta.id;
}

const live = () => account.state.documents.map((each) => each.id).sort();
const dead = () => account.state.tombstones.map((each) => each.id);
const sessionsAbout = () =>
	account.state.sessions.map((each) => each.documentId).sort();

beforeEach(async () => {
	clock = 100_000;
	account = fakeAccount(ME);
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-rejected-${++counter}`,
		now: () => clock,
	});
	await store.setSignedIn(ME, 1);
});
afterEach(() => store.close());

/** A synced document deleted here, one the server refuses, and one it takes. */
async function library() {
	const deleted = await add(`to be deleted at ${clock}`);
	await pass();
	await store.deleteDocument(deleted);
	clock += UNDO_MS;
	const added = [
		await add(`new one at ${clock}`),
		await add(`new two at ${clock}`),
	].sort();
	return { deleted, bad: added[0] as string, good: added[1] as string };
}

describe("a document the server will never take", () => {
	it("fails alone, at the announce or at the upload, on every pass", async () => {
		for (const where of ["announce", "upload"] as const) {
			const { deleted, bad, good } = await library();
			let announced = "";
			account.onCall((call: Call) => {
				if (where === "upload")
					return call.method === "PUT" && call.id === bad
						? refuse(400, "hash_mismatch")
						: undefined;
				if (call.path !== "announce") return;
				announced = announced === "" ? bad : good;
				return announced === bad ? refuse(400) : undefined;
			});
			const outcome = await pass();
			expect(outcome, where).toMatchObject({
				status: "synced",
				uploaded: 1,
				refused: 1,
			});
			expect(dead()).toContain(deleted);
			expect(live()).toContain(good);
			expect(live()).not.toContain(bad);
			// What is about it waits with it.
			expect(sessionsAbout()).toContain(good);
			expect(sessionsAbout()).not.toContain(bad);
			expect(await store.tombstones()).toEqual([]);
			expect(await store.load(bad)).not.toBeNull();

			// Taken later, it goes up.
			account.onCall(() => undefined);
			expect(await pass()).toMatchObject({ uploaded: 1, refused: 0 });
			expect(live()).toContain(bad);
			expect(sessionsAbout()).toContain(bad);
		}
	});

	it("fails alone in the push too", async () => {
		const ids = [await add("a"), await add("b"), await add("c")];
		await pass();
		for (const id of ids) await store.rename(id, `Renamed ${id}`);
		await store.setSetting("wpm", 420);
		const bad = ids[1] as string;
		account.onCall((call) =>
			call.body?.documents.some((each) => each.id === bad)
				? refuse(400)
				: undefined,
		);
		expect(await pass()).toMatchObject({ status: "synced", refused: 1 });
		const renamed = account.state.documents
			.filter((each) => each.title.startsWith("Renamed"))
			.map((each) => each.id);
		expect(renamed.sort()).toEqual(ids.filter((id) => id !== bad).sort());
		expect(account.state.settings.wpm?.value).toBe(420);
	});
});

describe("a failure that may pass", () => {
	it("stops the pass, and the delete has gone already", async () => {
		for (const status of [429, 503]) {
			const { deleted } = await library();
			account.onCall((call) =>
				call.path === "announce" ? refuse(status, "busy") : undefined,
			);
			expect(await pass()).toMatchObject({
				status: "unavailable",
				reason: "error",
			});
			expect(dead()).toContain(deleted);
			account.onCall(() => undefined);
			expect((await pass()).status).toBe("synced");
		}
	});
});

describe("a title longer than the account takes", () => {
	const LONG = "A very long title ".repeat(100);

	it("is cut when it is imported or given", async () => {
		const id = await add("imported", LONG);
		const imported = (await store.get(id))?.title ?? "";
		expect(imported.length).toBeLessThanOrEqual(1_000);
		expect(LONG.startsWith(imported)).toBe(true);
		await store.rename(id, `B${LONG}`);
		expect((await store.get(id))?.title.length).toBeLessThanOrEqual(1_000);
		// Never through the middle of a character.
		await store.rename(id, `${"x".repeat(999)}😀`);
		expect((await store.get(id))?.title).toBe("x".repeat(999));
		expect(await pass()).toMatchObject({ status: "synced", refused: 0 });
	});

	it("goes up cut when the Library already holds one, and its document still leaves at sign-out", async () => {
		const id = await add("from before");
		const [held] = (await createLibraryPort(store).readDevice("gen-1"))
			.documents;
		if (!held) throw new Error("nothing held");
		await store.applySync([
			{
				kind: "update-document",
				document: { ...held, title: LONG.trim(), titleChangedAt: 5 },
			},
		]);
		const outcome = await pass();
		expect(outcome).toMatchObject({ status: "synced", uploaded: 1 });
		expect(account.state.documents[0]?.title.length).toBeLessThanOrEqual(1_000);
		expect(await pass()).toMatchObject({
			status: "synced",
			uploaded: 0,
			refused: 0,
		});
		const { documents } = await createLibraryPort(store).readDevice("gen-1");
		expect(await store.removeSynced(ME, { documents, sessions: [] })).toBe(1);
		expect(await store.get(id)).toBeNull();
	});
});
