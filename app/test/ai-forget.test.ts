import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import type { ServerState } from "@speeedy/sync";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AiCache, memoryAiCache } from "../src/lib/ai/cache.ts";
import { forgettingQuizzes, reconcileQuizzes } from "../src/lib/ai/forget.ts";
import {
	listQuizzes,
	type NewQuiz,
	saveQuiz,
} from "../src/lib/ai/saved-quizzes.ts";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
	UNDO_MS,
} from "../src/lib/library/store.ts";
import { removeSyncedLibrary } from "../src/lib/sync/sign-out.ts";

const ME = "acct-me";
let counter = 0;
let clock = 10_000;
let store: LibraryStore;
let cache: AiCache;
let quizzes = 0;

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

const quiz = (contentHash: string): NewQuiz => ({
	contentHash,
	language: "en",
	lead: "lead",
	start: { block: 0, offset: 0 },
	wpm: 240,
	questions: [1, 2, 3, 4, 5].map((n) => ({
		q: `Q${n}?`,
		options: ["a", "b", "c", "d"] as [string, string, string, string],
		answer: 0 as const,
		evidence: `E${n}.`,
	})),
	places: [null, null, null, null, null],
});

const keep = (hash: string) =>
	saveQuiz(
		{ cache, now: () => clock, newId: () => `quiz-${++quizzes}` },
		quiz(hash),
	);
const kept = async (hash: string) => (await listQuizzes(cache, hash)).length;
const sweep = () => reconcileQuizzes({ cache, store, now: () => clock });

async function add(text: string, deviceOnly = false) {
	const { meta } = await store.addDocument({
		document: doc(text),
		title: text,
		language: "en",
	});
	if (deviceOnly) await store.setDeviceOnly(meta.id, true);
	return meta;
}

beforeEach(() => {
	clock = 10_000;
	quizzes = 0;
	cache = memoryAiCache();
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-forget-${++counter}`,
		now: () => clock,
	});
});

afterEach(() => {
	store.close();
	vi.useRealTimers();
});

describe("reconciling saved quizzes with the Library", () => {
	it("keeps the quizzes of a document that is there", async () => {
		const meta = await add("one");
		await keep(meta.contentHash);
		await sweep();
		expect(await kept(meta.contentHash)).toBe(1);
	});

	it("removes the quizzes of a document that is gone, once its undo window is over", async () => {
		const meta = await add("one");
		await keep(meta.contentHash);
		await store.deleteDocument(meta.id);
		await sweep();
		// Still inside the window in which Undo brings the document back.
		expect(await kept(meta.contentHash)).toBe(1);
		clock += UNDO_MS + 1;
		await sweep();
		expect(await kept(meta.contentHash)).toBe(0);
	});

	it("removes the quizzes of a hash no document ever had", async () => {
		await keep("orphan");
		await sweep();
		expect(await kept("orphan")).toBe(0);
	});

	it("keeps another document's quizzes when one is removed", async () => {
		const a = await add("alpha");
		const b = await add("beta");
		await keep(a.contentHash);
		await keep(b.contentHash);
		await store.deleteDocument(a.id);
		clock += UNDO_MS + 1;
		await sweep();
		expect(await kept(a.contentHash)).toBe(0);
		expect(await kept(b.contentHash)).toBe(1);
	});

	it("keeps a hash while any document with it is left", async () => {
		const meta = await add("twin");
		const twin = {
			list: async () => [meta, { ...meta, id: "twin-2" }],
			tombstones: async () => [],
		};
		await keep(meta.contentHash);
		await reconcileQuizzes({ cache, store: twin, now: () => clock });
		expect(await kept(meta.contentHash)).toBe(1);
		const oneLeft = { ...twin, list: async () => [{ ...meta, id: "twin-2" }] };
		await reconcileQuizzes({ cache, store: oneLeft, now: () => clock });
		expect(await kept(meta.contentHash)).toBe(1);
		const none = { ...twin, list: async () => [] };
		await reconcileQuizzes({ cache, store: none, now: () => clock });
		expect(await kept(meta.contentHash)).toBe(0);
	});

	it("removes nothing when the Library can't be read", async () => {
		await keep("h");
		const broken = {
			list: async () => {
				throw new Error("storage failed");
			},
			tombstones: async () => [],
		};
		await expect(
			reconcileQuizzes({ cache, store: broken, now: () => clock }),
		).resolves.toBeUndefined();
		expect(await kept("h")).toBe(1);
	});

	it("removes nothing when the tombstones can't be read", async () => {
		await keep("h");
		const broken = {
			list: async () => [],
			tombstones: async () => {
				throw new Error("storage failed");
			},
		};
		await reconcileQuizzes({ cache, store: broken, now: () => clock });
		expect(await kept("h")).toBe(1);
	});

	it("never throws when the cache fails", async () => {
		const failing: AiCache = {
			...memoryAiCache(),
			removeExcept: async () => {
				throw new Error("quota");
			},
		};
		await expect(
			reconcileQuizzes({ cache: failing, store, now: () => clock }),
		).resolves.toBeUndefined();
	});
});

describe("the Library, as it forgets saved quizzes", () => {
	/** The Library whose removals tidy the cache, with its timers held. */
	const watched = () => forgettingQuizzes(store, { reconcile: () => sweep() });

	it("keeps a deleted document's quizzes through Undo", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const library = watched();
		const meta = await add("one");
		await keep(meta.contentHash);
		const removed = await library.deleteDocument(meta.id);
		await vi.advanceTimersByTimeAsync(100);
		expect(await kept(meta.contentHash)).toBe(1);
		await library.restoreDocument(removed);
		clock += UNDO_MS + 1;
		await vi.advanceTimersByTimeAsync(UNDO_MS + 1_000);
		expect(await kept(meta.contentHash)).toBe(1);
	});

	it("removes them when the delete is past Undo", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const library = watched();
		const meta = await add("one");
		await keep(meta.contentHash);
		await library.deleteDocument(meta.id);
		clock += UNDO_MS + 1;
		await vi.advanceTimersByTimeAsync(UNDO_MS + 1_000);
		expect(await kept(meta.contentHash)).toBe(0);
	});

	it("does not let a failing cache break a delete", async () => {
		const library = forgettingQuizzes(store, {
			reconcile: async () => {
				throw new Error("cache failed");
			},
		});
		const meta = await add("one");
		await expect(library.deleteDocument(meta.id)).resolves.toBeDefined();
		expect(await store.get(meta.id)).toBeNull();
	});

	it("removes them when another device's delete takes the document", async () => {
		const library = watched();
		const meta = await add("one");
		await keep(meta.contentHash);
		await library.applySync([{ kind: "remove-document", id: meta.id }]);
		expect(await store.get(meta.id)).toBeNull();
		expect(await kept(meta.contentHash)).toBe(0);
	});

	it("keeps them when the remote delete leaves the document, kept on this device only", async () => {
		const library = watched();
		const meta = await add("one", true);
		await keep(meta.contentHash);
		await library.applySync([{ kind: "remove-document", id: meta.id }]);
		expect(await store.get(meta.id)).not.toBeNull();
		expect(await kept(meta.contentHash)).toBe(1);
	});

	it("does not let a failing cache break a sync that removes a document", async () => {
		const library = forgettingQuizzes(store, {
			reconcile: async () => {
				throw new Error("cache failed");
			},
		});
		const meta = await add("one");
		await library.applySync([{ kind: "remove-document", id: meta.id }]);
		expect(await store.get(meta.id)).toBeNull();
	});

	describe("on sign-out that removes the synced Library", () => {
		const json = (body: unknown) =>
			new Response(JSON.stringify(body), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		const pulling = (server: ServerState): typeof fetch =>
			(async () =>
				json({
					...server,
					cursor: `${server.generation}.5`,
					reset: false,
					hasMore: false,
					usedBytes: 0,
					account: ME,
				})) as unknown as typeof fetch;

		async function accountAsHere(): Promise<ServerState> {
			const device = await createLibraryPort(store).readDevice("g1");
			return {
				generation: "g1",
				documents: device.documents
					.filter((each) => !each.deviceOnly && each.owner === ME)
					.map(
						({
							deviceOnly: _d,
							deviceOnlyChangedAt: _c,
							owner: _o,
							holdUntil: _h,
							...rest
						}) => rest,
					),
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
			};
		}

		beforeEach(async () => {
			await store.setSignedIn(ME, 1);
		});

		it("removes the quizzes of every synced document it removes, and keeps the rest", async () => {
			const library = watched();
			const synced = await add("synced");
			const local = await add("device only", true);
			await keep(synced.contentHash);
			await keep(local.contentHash);
			const server = await accountAsHere();
			const result = await removeSyncedLibrary({
				clearVoiceAudio: async () => {},
				store: library,
				fetcher: pulling(server),
				account: ME,
			});
			expect(result).toEqual({ removed: 1, unsynced: 0 });
			expect(await kept(synced.contentHash)).toBe(0);
			expect(await kept(local.contentHash)).toBe(1);
		});

		it("keeps them when nothing was removed", async () => {
			const library = watched();
			const synced = await add("synced");
			await keep(synced.contentHash);
			const offline = (async () => {
				throw new TypeError("network down");
			}) as unknown as typeof fetch;
			expect(
				await removeSyncedLibrary({
					clearVoiceAudio: async () => {},
					store: library,
					fetcher: offline,
					account: ME,
				}),
			).toBe("unreachable");
			expect(await kept(synced.contentHash)).toBe(1);
		});

		it("signs out all the same when the cache fails", async () => {
			const library = forgettingQuizzes(store, {
				reconcile: async () => {
					throw new Error("cache failed");
				},
			});
			await add("synced");
			const server = await accountAsHere();
			const result = await removeSyncedLibrary({
				clearVoiceAudio: async () => {},
				store: library,
				fetcher: pulling(server),
				account: ME,
			});
			expect(result).toEqual({ removed: 1, unsynced: 0 });
		});
	});
});
