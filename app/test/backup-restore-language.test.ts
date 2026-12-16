/*
 * Ticket #93: restoring a backup made before a document was deleted. Deleting a document stamps
 * the language it is read in then onto its Sessions, so a backup from before the delete can hold
 * another language for the same Session. For a Session this Library already holds, the restore
 * keeps the device's document and language: the delete is the newer fact. An achievement already
 * earned keeps its `earnedAt` through the restore, and one not earned is not earned by it.
 */
import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { createBackup } from "../src/lib/backup/create.ts";
import { restoreBackup } from "../src/lib/backup/restore.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { buildAchievements } from "../src/lib/stats/achievements.ts";

let counter = 0;
let ids = 0;
let clock = 1_000_000;
const stores: LibraryStore[] = [];

afterEach(() => {
	for (const each of stores.splice(0)) each.close();
});

const device = (): LibraryStore => {
	const label = `lang-${++counter}`;
	const store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-restore-language-${label}`,
		now: () => ++clock,
		newId: () => `${label}-${++ids}`,
	});
	stores.push(store);
	return store;
};

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

const backupOf = async (store: LibraryStore) =>
	(await createBackup(store, { now: () => clock })).blob.text();

const twoLanguages = async (store: LibraryStore) => {
	const found = buildAchievements({
		sessions: await store.sessions(),
		trainingResults: await store.trainingResults(),
		documents: await store.list(),
		goalChanges: await store.dailyGoalChanges(),
		timeZone: "UTC",
	}).find((each) => each.id === "two-languages");
	if (found === undefined) throw new Error("no two-languages achievement");
	return found;
};

/**
 * The ID a restored document takes when its own is taken by the delete. Which of two equal
 * copies of a Session the merge keeps can turn on how the two document IDs sort, so the tests
 * choose: `z…` sorts after every ID the stores above make, `0…` before.
 */
const restoreAs = (prefix: "0" | "z") => ({
	newId: () => `${prefix}-restored-${++ids}`,
});

const session = (documentId: string | null, startedAt: number) => ({
	documentId,
	date: "2026-11-03",
	startedAt,
	activeMs: 60_000,
	wordsRead: 250,
	wpm: 250,
});

/** Alpha and Beta, one Session on each, Alpha's first. */
async function twoDocuments(
	store: LibraryStore,
	alphaLanguage: string,
	betaLanguage: string,
) {
	const alpha = await store.addDocument({
		document: doc("alpha text"),
		title: "Alpha",
		language: alphaLanguage,
	});
	const beta = await store.addDocument({
		document: doc("beta text"),
		title: "Beta",
		language: betaLanguage,
	});
	const early = await store.addSession(
		session(alpha.meta.id, 1_700_000_000_000),
	);
	await store.addSession(session(beta.meta.id, 1_700_000_100_000));
	return { alpha: alpha.meta, beta: beta.meta, early };
}

describe("restoring a backup made before a document was deleted (ticket 93)", () => {
	it("keeps the device's language for a Session, and does not earn Two languages", async () => {
		const store = device();
		const { alpha, early } = await twoDocuments(store, "fr", "de");
		// Taken while Alpha is French: Two languages is earned, at the second Session.
		const backup = await backupOf(store);
		expect(await twoLanguages(store)).toMatchObject({
			progress: 1,
			earnedAt: 1_700_000_100_000,
		});

		// The reader corrects Alpha to German, then deletes it: the Session now says German.
		await store.setLanguageOverride(alpha.id, "de");
		await store.deleteDocument(alpha.id);
		const kept = await twoLanguages(store);
		expect(kept.earnedAt).toBeUndefined();

		expect((await restoreBackup(store, backup, restoreAs("z"))).ok).toBe(true);
		expect(
			(await store.sessions()).find((each) => each.id === early.id),
		).toMatchObject({ documentId: alpha.id, language: "de" });
		expect(await twoLanguages(store)).toEqual(kept);
	});

	it("keeps an earned Two languages and its earnedAt through the restore", async () => {
		const store = device();
		const { alpha } = await twoDocuments(store, "en", "en");
		const backup = await backupOf(store);

		// Alpha was German all along: the delete stamps "de" on its Session, the backup says "en".
		await store.setLanguageOverride(alpha.id, "de");
		await store.deleteDocument(alpha.id);
		const kept = await twoLanguages(store);
		expect(kept).toMatchObject({ progress: 1, earnedAt: 1_700_000_100_000 });

		expect((await restoreBackup(store, backup, restoreAs("z"))).ok).toBe(true);
		expect(await twoLanguages(store)).toEqual(kept);
	});

	it("leaves a Session with no language when the delete recorded none", async () => {
		const store = device();
		const { alpha, early } = await twoDocuments(store, "fr", "de");
		const backup = await backupOf(store);

		// Marked as no known language, then deleted: the Session records none.
		await store.setLanguageOverride(alpha.id, "und");
		await store.deleteDocument(alpha.id);
		const kept = await twoLanguages(store);
		expect(kept.earnedAt).toBeUndefined();

		expect((await restoreBackup(store, backup, restoreAs("0"))).ok).toBe(true);
		expect(
			(await store.sessions()).find((each) => each.id === early.id),
		).not.toHaveProperty("language");
		expect(await twoLanguages(store)).toEqual(kept);
	});

	it("never changes Two languages, for any Library, a backup, a delete, then the restore", async () => {
		const tag = fc.constantFrom("en", "fr", "de", "es", "und");
		const history = fc.record({
			documents: fc.array(
				fc.record({
					language: tag,
					override: fc.option(tag, { nil: null }),
					correction: fc.option(tag, { nil: null }),
					deleted: fc.boolean(),
				}),
				{ minLength: 1, maxLength: 4 },
			),
			sessions: fc.array(
				fc.record({
					document: fc.integer({ min: -1, max: 3 }),
					startedAt: fc.integer({ min: 0, max: 50 }),
					activeMs: fc.constantFrom(30_000, 60_000),
				}),
				{ maxLength: 8 },
			),
		});
		const sorts = fc.constantFrom("0" as const, "z" as const);
		await fc.assert(
			fc.asyncProperty(
				history,
				sorts,
				async ({ documents, sessions }, prefix) => {
					const store = device();
					const added: { id: string; correction: string | null }[] = [];
					for (const [index, each] of documents.entries()) {
						const { meta } = await store.addDocument({
							document: doc(`text number ${index} for ticket 93`),
							title: `Text ${index}`,
							language: each.language,
						});
						if (each.override !== null) {
							await store.setLanguageOverride(meta.id, each.override);
						}
						added.push({ id: meta.id, correction: each.correction });
					}
					for (const each of sessions) {
						await store.addSession({
							...session(
								added[each.document]?.id ?? null,
								1_700_000_000_000 + each.startedAt,
							),
							activeMs: each.activeMs,
						});
					}
					const backup = await backupOf(store);
					// After the backup the reader corrects some languages, and deletes some documents.
					for (const { id, correction } of added) {
						if (correction !== null) {
							await store.setLanguageOverride(id, correction);
						}
					}
					for (const [index, each] of documents.entries()) {
						const id = added[index]?.id;
						if (each.deleted && id) await store.deleteDocument(id);
					}
					const before = await twoLanguages(store);

					const result = await restoreBackup(store, backup, restoreAs(prefix));
					expect(result.ok).toBe(true);
					expect(await twoLanguages(store)).toEqual(before);
				},
			),
			{ numRuns: 100 },
		);
	});
});
