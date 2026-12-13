import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { type ServerState, syncDevice } from "@speeedy/sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { watchWrites } from "../src/lib/sync/changes.ts";
import type { ChangeReason } from "../src/lib/sync/controller.ts";

// Every write the reader makes reaches Sync as a change, and Sync's own writes never do (or
// a pass would start the next one). The Library underneath is real, on fake IndexedDB.

let counter = 0;
let clock = 1_000;
let raw: LibraryStore;
let store: LibraryStore;
let reasons: ChangeReason[];

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

beforeEach(() => {
	clock = 1_000;
	reasons = [];
	raw = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-changes-${++counter}`,
		now: () => clock++,
	});
	store = watchWrites(raw, (reason) => reasons.push(reason));
});

afterEach(() => store.close());

const add = (text: string) =>
	store
		.addDocument({ document: doc(text), title: "A title", language: "en" })
		.then(({ meta }) => meta);

describe("the reader's writes", () => {
	it("report what changed, once each, after the write has landed", async () => {
		const meta = await add("one two three");
		expect(reasons).toEqual(["import"]);
		await store.rename(meta.id, "Another title");
		await store.setLanguageOverride(meta.id, "fr");
		await store.setDeviceOnly(meta.id, true);
		await store.setDeviceOnly(meta.id, false);
		await store.savePosition(meta.id, { block: 0, offset: 4 }, 0.3);
		await store.setSetting("libraryLineHidden", true);
		await store.setDailyGoal({ minutes: 15, effectiveDate: "2026-12-13" });
		await store.addSession({
			documentId: meta.id,
			date: "2026-12-13",
			startedAt: 5,
			activeMs: 60_000,
			wordsRead: 300,
			wpm: 300,
		});
		await store.addTrainingResult({ kind: "benchmark", scores: { wpm: 300 } });
		const removed = await store.deleteDocument(meta.id);
		await store.restoreDocument(removed);
		await store.restore(() => ({
			documents: [],
			sessions: [],
			settings: [],
			dailyGoalChanges: [],
			trainingResults: [],
		}));
		expect(reasons).toEqual([
			"import",
			"rename",
			"rename",
			"rename",
			"rename",
			"position",
			"settings",
			"settings",
			"session-end",
			"session-end",
			"delete",
			"delete",
			"import",
		]);
		// The write had landed when the change was reported.
		expect((await raw.get(meta.id))?.title).toBe("Another title");
	});

	it("report nothing for a write that failed", async () => {
		await expect(store.rename("missing", "A title")).rejects.toThrow();
		expect(reasons).toEqual([]);
	});

	it("report nothing for reads, nor for Sync's own writes", async () => {
		const meta = await add("one two three");
		reasons = [];
		await store.list();
		await store.load(meta.id);
		await store.syncRecords();
		await store.setCurrent(meta.id);
		await store.applySync([
			{
				kind: "update-document",
				document: {
					id: meta.id,
					contentHash: meta.contentHash,
					language: "en",
					title: "From another device",
					titleChangedAt: 99_999,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: 0,
				},
			},
		]);
		await store.applyRemotePosition(meta.id, {
			position: { block: 0, offset: 2 },
			progress: 0.2,
			positionChangedAt: 200_000,
		});
		expect(reasons).toEqual([]);
	});
});

describe("a device-only document's Sessions", () => {
	it("stay off the account after the document is deleted, though the account knew it", async () => {
		// Synced first, so the account holds it.
		const meta = await add("kept private later");
		const before = await createLibraryPort(raw).readDevice("gen-1");
		const server: ServerState = {
			generation: "gen-1",
			documents: before.documents.map(
				({ deviceOnly: _d, deviceOnlyChangedAt: _t, ...rest }) => rest,
			),
			tombstones: [],
			sessions: [],
			settings: {},
			dailyGoalChanges: [],
			trainingResults: [],
		};
		await store.setDeviceOnly(meta.id, true);
		const privateSession = await store.addSession({
			documentId: meta.id,
			date: "2026-12-13",
			startedAt: 10,
			activeMs: 60_000,
			wordsRead: 300,
			wpm: 300,
		});
		await store.deleteDocument(meta.id);

		for (const state of [
			server,
			// …and after the account has taken the device-only switch as a delete.
			{
				...server,
				documents: [],
				tombstones: [
					{ id: meta.id, contentHash: meta.contentHash, deletedAt: 1 },
				],
			},
		]) {
			const device = await createLibraryPort(raw).readDevice("gen-1");
			const merged = syncDevice({
				device,
				server: state,
				now: clock,
				newId: () => "fresh",
			});
			if (merged.status !== "synced") throw new Error("expected a pass");
			expect(merged.push.sessions.map((each) => each.id)).not.toContain(
				privateSession.id,
			);
		}
	});
});
