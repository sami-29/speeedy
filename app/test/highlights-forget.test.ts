import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import type { ServerState } from "@speeedy/sync";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	forgettingHighlights,
	reconcileHighlights,
} from "../src/lib/highlights/forget.ts";
import {
	type HighlightStore,
	memoryHighlightStore,
} from "../src/lib/highlights/store.ts";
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
let highlights: HighlightStore;
let seq = 0;

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

const mark = (contentHash: string) =>
	highlights.put({
		id: `hl-${++seq}`,
		contentHash,
		start: { block: 0, offset: 0 },
		end: { block: 0, offset: 3 },
		createdAt: clock,
		updatedAt: clock,
	});

const kept = async (hash: string) => (await highlights.byHash(hash)).length;
const sweep = () =>
	reconcileHighlights({ highlights, store, now: () => clock });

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
	seq = 0;
	highlights = memoryHighlightStore();
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-hl-forget-${++counter}`,
		now: () => clock,
	});
});

afterEach(() => {
	store.close();
	highlights.close();
	vi.useRealTimers();
});

describe("reconciling Highlights with the Library", () => {
	it("keeps highlights of a document that is in the Library", async () => {
		const meta = await add("one");
		await mark(meta.contentHash);
		await sweep();
		expect(await kept(meta.contentHash)).toBe(1);
	});

	it("keeps highlights during the document delete Undo window and removes them after", async () => {
		const meta = await add("one");
		await mark(meta.contentHash);
		await store.deleteDocument(meta.id);
		await sweep();
		expect(await kept(meta.contentHash)).toBe(1);
		clock += UNDO_MS + 1;
		await sweep();
		expect(await kept(meta.contentHash)).toBe(0);
	});

	it("keeps another document's highlights when one is deleted", async () => {
		const a = await add("alpha");
		const b = await add("beta");
		await mark(a.contentHash);
		await mark(b.contentHash);
		await store.deleteDocument(a.id);
		clock += UNDO_MS + 1;
		await sweep();
		expect(await kept(a.contentHash)).toBe(0);
		expect(await kept(b.contentHash)).toBe(1);
	});

	it("removes nothing when the Library cannot be read", async () => {
		await mark("hash-x");
		const broken = {
			list: async () => {
				throw new Error("storage failed");
			},
			tombstones: async () => [],
		};
		await expect(
			reconcileHighlights({ highlights, store: broken, now: () => clock }),
		).resolves.toBeUndefined();
		expect(await kept("hash-x")).toBe(1);
	});
});

describe("the Library, as it forgets Highlights", () => {
	const watched = () =>
		forgettingHighlights(store, { reconcile: () => sweep() });

	it("keeps a deleted document's highlights through Undo", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const library = watched();
		const meta = await add("one");
		await mark(meta.contentHash);
		const removed = await library.deleteDocument(meta.id);
		await vi.advanceTimersByTimeAsync(100);
		expect(await kept(meta.contentHash)).toBe(1);
		await library.restoreDocument(removed);
		clock += UNDO_MS + 1;
		await vi.advanceTimersByTimeAsync(UNDO_MS + 1_000);
		expect(await kept(meta.contentHash)).toBe(1);
	});

	it("removes them once the delete Undo window passes", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const library = watched();
		const meta = await add("one");
		await mark(meta.contentHash);
		await library.deleteDocument(meta.id);
		clock += UNDO_MS + 1;
		await vi.advanceTimersByTimeAsync(UNDO_MS + 1_000);
		expect(await kept(meta.contentHash)).toBe(0);
	});

	it("forwards contentHash on deleteDocument", async () => {
		const library = watched();
		const meta = await add("one");
		await expect(
			library.deleteDocument(meta.id, "wrong-hash"),
		).rejects.toThrow();
		expect(await store.get(meta.id)).not.toBeNull();
	});

	it("removes highlights when another device's Sync delete removes the document", async () => {
		const library = watched();
		const meta = await add("one");
		await mark(meta.contentHash);
		await library.applySync([{ kind: "remove-document", id: meta.id }]);
		expect(await kept(meta.contentHash)).toBe(0);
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

		it("removes highlights of removed synced documents and keeps device-only ones", async () => {
			const library = watched();
			const synced = await add("synced");
			const local = await add("device only", true);
			await mark(synced.contentHash);
			await mark(local.contentHash);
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
	});
});
