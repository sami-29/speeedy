/*
 * Ticket #114: Sync after a document delete. Deleting a document stamps the language it is read
 * in then onto its Sessions (ticket 91). Another device can still hold those Sessions in the
 * language they were first read in. Whichever device syncs first, both must end on the
 * language the delete wrote, so Two languages and its `earnedAt` stay as the delete left them.
 */
import "fake-indexeddb/auto";
import {
	applyPush,
	type ServerState,
	type SyncDocument,
	syncDevice,
} from "@speeedy/sync";
import { describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import type { LibraryStore } from "../src/lib/library/store.ts";
import { achievementsOf, doc, libraryDevices } from "./library-devices.ts";

let clock = 1_000_000;
// Every write moves the clock on, so each change has a time of its own.
const { device } = libraryDevices("sync-language", () => ++clock);

const twoLanguages = async (store: LibraryStore) => {
	const found = (await achievementsOf(store)).find(
		(each) => each.id === "two-languages",
	);
	if (found === undefined) throw new Error("no two-languages achievement");
	return found;
};

/** One Account's server, and a Sync pass that runs the real merge between it and a store. */
function account() {
	let server: ServerState = {
		generation: "gen-1",
		documents: [],
		tombstones: [],
		sessions: [],
		settings: {},
		dailyGoalChanges: [],
		trainingResults: [],
	};
	const texts = new Map<string, string>();
	const generations = new Map<LibraryStore, string>();
	let ids = 0;
	return {
		sessions: () => server.sessions,
		async sync(store: LibraryStore) {
			const port = createLibraryPort(store, { now: () => clock });
			const result = syncDevice({
				device: await port.readDevice(generations.get(store) ?? null),
				server,
				now: ++clock,
				newId: () => `again-${++ids}`,
				firstSyncAnswer: "add",
				sendHeld: true,
			});
			if (result.status !== "synced") throw new Error("asked a question");
			for (const id of result.push.uploads) {
				const text = await port.textOf(id);
				if (text !== null) texts.set(id, text);
			}
			await port.applyWrites(result.writes);
			const pushed = applyPush(server, result.push);
			expect(pushed.refused).toEqual([]);
			server = pushed.server;
			for (const id of result.downloads) {
				const held = server.documents.find((each) => each.id === id);
				const text = texts.get(id);
				if (held && text) await port.receive(held as SyncDocument, text);
			}
			generations.set(store, result.generation);
		},
	};
}

const session = (documentId: string, startedAt: number) => ({
	documentId,
	date: "2026-11-03",
	startedAt,
	activeMs: 60_000,
	wordsRead: 250,
	wpm: 250,
});

describe("Sync after a document delete (ticket 114)", () => {
	// German sorts before both English and French, so a merge that keeps the later code brings
	// the language from before the delete back.
	const cases = [
		{ alpha: "fr", beta: "de", earned: false },
		{ alpha: "en", beta: "en", earned: true },
	];
	const orders = [
		{ name: "the deleting device first", first: 0 },
		{ name: "the other device first", first: 1 },
	];

	for (const { alpha: first, beta: betaLanguage, earned } of cases) {
		for (const { name, first: leader } of orders) {
			it(`keeps Two languages on both devices: Alpha ${first} corrected to de, Beta ${betaLanguage}, ${name}`, async () => {
				const sync = account();
				const a = device("a");
				const b = device("b");
				const alpha = await a.addDocument({
					document: doc("alpha text"),
					title: "Alpha",
					language: first,
				});
				const beta = await a.addDocument({
					document: doc("beta text"),
					title: "Beta",
					language: betaLanguage,
				});
				const early = await a.addSession(
					session(alpha.meta.id, 1_700_000_000_000),
				);
				await a.addSession(session(beta.meta.id, 1_700_000_100_000));
				await sync.sync(a);
				await sync.sync(b);
				expect(await b.sessions()).toHaveLength(2);

				// The reader corrects Alpha to German; both devices learn it while it is kept.
				await a.setLanguageOverride(alpha.meta.id, "de");
				await sync.sync(a);
				await sync.sync(b);
				// Device B still holds the Session in the language it was first read in.
				expect(
					(await b.sessions()).find((each) => each.id === early.id)?.language,
				).toBe(first);

				await a.deleteDocument(alpha.meta.id);
				const kept = await twoLanguages(a);
				expect(kept.progress === 1).toBe(earned);
				expect(await twoLanguages(b)).toEqual(kept);

				const [one, two] = leader === 0 ? [a, b] : [b, a];
				for (let round = 0; round < 3; round++) {
					await sync.sync(one);
					await sync.sync(two);
				}

				for (const store of [a, b]) {
					expect(
						(await store.sessions()).find((each) => each.id === early.id)
							?.language,
					).toBe("de");
					expect(await twoLanguages(store)).toEqual(kept);
				}
				expect(
					sync.sessions().find((each) => each.id === early.id)?.language,
				).toBe("de");
			});
		}
	}
});
