import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseLegacyText } from "../src/lib/legacy-import/parse.ts";
import { runLegacyImport } from "../src/lib/legacy-import/run.ts";
import {
	rerunLegacyImport,
	startLegacyImport,
} from "../src/lib/legacy-import/start.ts";
import {
	dismissNotice,
	LEGACY_STATE_KEY,
	loadLegacyState,
	noticeVisible,
	saveLegacyState,
} from "../src/lib/legacy-import/state.ts";
import { library } from "../src/lib/library/instance.ts";
import {
	createLibraryStore,
	type LibraryStore,
} from "../src/lib/library/store.ts";

const memory = (initial: Record<string, string> = {}) => {
	const map = new Map(Object.entries(initial));
	return {
		map,
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => void map.set(key, value),
	};
};

describe("what 2.0 remembers about the import", () => {
	it("starts with nothing checked and no notice", () => {
		expect(loadLegacyState(memory())).toEqual({
			checked: false,
			found: false,
			brought: 0,
			dismissed: false,
		});
		expect(noticeVisible(loadLegacyState(memory()))).toBe(false);
	});

	it("shows the notice once 1.x data was found, until it is dismissed", () => {
		const storage = memory();
		saveLegacyState(storage, {
			checked: true,
			found: true,
			brought: 4,
			dismissed: false,
		});
		expect(noticeVisible(loadLegacyState(storage))).toBe(true);
		const after = dismissNotice(storage);
		expect(after.dismissed).toBe(true);
		expect(noticeVisible(after)).toBe(false);
		// For good: a later load reads it dismissed.
		expect(noticeVisible(loadLegacyState(storage))).toBe(false);
		expect(loadLegacyState(storage).brought).toBe(4);
	});

	it("never shows the notice to a reader with no 1.x data", () => {
		const storage = memory();
		saveLegacyState(storage, {
			checked: true,
			found: false,
			brought: 0,
			dismissed: false,
		});
		expect(noticeVisible(loadLegacyState(storage))).toBe(false);
	});

	it("reads damaged or foreign values as nothing remembered", () => {
		for (const raw of ["not json", "[]", "7", '{"checked":"yes"}']) {
			const state = loadLegacyState(memory({ [LEGACY_STATE_KEY]: raw }));
			expect(state.checked).toBe(false);
			expect(noticeVisible(state)).toBe(false);
		}
	});

	it("copes with storage that is out of reach", () => {
		expect(loadLegacyState(undefined).checked).toBe(false);
		expect(() =>
			saveLegacyState(undefined, {
				checked: true,
				found: true,
				brought: 1,
				dismissed: false,
			}),
		).not.toThrow();
		expect(dismissNotice(undefined).dismissed).toBe(true);
	});
});

describe("running the import on a first load", () => {
	let counter = 0;
	let store: LibraryStore;
	const opened: LibraryStore[] = [];

	beforeEach(() => {
		store = createLibraryStore({ name: `legacy-run-${++counter}` });
		opened.push(store);
	});

	afterEach(async () => {
		for (const each of opened.splice(0)) each.close();
		await new Promise<void>((resolve) => {
			const request = indexedDB.deleteDatabase("speeedy-db");
			request.onsuccess = () => resolve();
			request.onerror = () => resolve();
			request.onblocked = () => resolve();
		});
	});

	const build1x = async () => {
		const db = await openDB("speeedy-db", 2, {
			upgrade(upgrading) {
				upgrading.createObjectStore("profile");
				upgrading.createObjectStore("documents", { keyPath: "id" });
			},
		});
		await db.put("documents", {
			id: "a",
			title: "Old one",
			text: "Some old text.\n\nMore of it.",
			savedAt: "2026-02-01T00:00:00.000Z",
			resumeWordIndex: 0,
			completionPercent: 0,
		});
		db.close();
	};

	const snapshot1x = async () => {
		const db = await openDB("speeedy-db");
		try {
			return {
				version: db.version,
				documents: await db.getAll("documents"),
				profile: await db.getAll("profile"),
			};
		} finally {
			db.close();
		}
	};

	const env = (storage = memory()) => ({
		storage,
		env: {
			indexedDB,
			storage,
			library: store,
			parse: parseLegacyText,
		},
	});

	it("finds nothing, remembers that, and shows no notice", async () => {
		const { storage, env: runEnv } = env();
		const outcome = await runLegacyImport(runEnv);
		expect(outcome.outcome).toBe("absent");
		expect(outcome.state).toMatchObject({ checked: true, found: false });
		expect(noticeVisible(loadLegacyState(storage))).toBe(false);
		expect((await indexedDB.databases()).map((db) => db.name)).not.toContain(
			"speeedy-db",
		);
	});

	it("imports what it finds, remembers that, and shows the notice", async () => {
		await build1x();
		const { storage, env: runEnv } = env();
		const outcome = await runLegacyImport(runEnv);
		expect(outcome.outcome).toBe("imported");
		expect(outcome.result?.documents.imported).toBe(1);
		expect(outcome.state).toMatchObject({
			checked: true,
			found: true,
			brought: 1,
			dismissed: false,
		});
		expect(noticeVisible(loadLegacyState(storage))).toBe(true);
		expect(await store.list()).toHaveLength(1);
	});

	it("runs once: a second load reads nothing and adds nothing", async () => {
		await build1x();
		const { env: runEnv } = env();
		await runLegacyImport(runEnv);
		const [meta] = await store.list();
		await store.deleteDocument(meta?.id ?? "");
		// The 1.x database is still there, and a document deleted in 2.0 stays deleted.
		const second = await runLegacyImport(runEnv);
		expect(second.outcome).toBe("skipped");
		expect(await store.list()).toEqual([]);
	});

	it("leaves the 1.x database exactly as it was", async () => {
		await build1x();
		const before = await snapshot1x();
		await runLegacyImport(env().env);
		expect(await snapshot1x()).toEqual(before);
	});

	it("carries over texts added after the first load without duplicating content or changing 1.x data", async () => {
		await build1x();
		const storage = memory();
		vi.stubGlobal("window", { localStorage: storage });
		try {
			await startLegacyImport();
			const first = await library().list();
			expect(first).toHaveLength(1);
			dismissNotice(storage);

			const db = await openDB("speeedy-db");
			try {
				const original = await db.get("documents", "a");
				await db.put("documents", { ...original, id: "b", title: "Copy" });
				await db.put("documents", {
					...original,
					id: "c",
					title: "Added in Classic",
					text: "A brand new reading document.",
				});
			} finally {
				db.close();
			}
			const before = await snapshot1x();

			const rerun = await rerunLegacyImport();
			expect(rerun?.result?.documents).toEqual({
				imported: 1,
				duplicate: 2,
				skipped: 0,
			});
			const repeated = await rerunLegacyImport();
			expect(repeated?.result?.documents).toEqual({
				imported: 0,
				duplicate: 3,
				skipped: 0,
			});
			const documents = await library().list();
			expect(documents.map(({ title }) => title).sort()).toEqual([
				"Added in Classic",
				"Old one",
			]);
			expect(documents).toEqual(expect.arrayContaining(first));
			expect(noticeVisible(loadLegacyState(storage))).toBe(false);
			expect(await snapshot1x()).toEqual(before);
		} finally {
			library().close();
			vi.unstubAllGlobals();
		}
	});

	it("tries again next load when the browser cannot list databases", async () => {
		const { storage, env: runEnv } = env();
		const outcome = await runLegacyImport({
			...runEnv,
			indexedDB: { open: indexedDB.open.bind(indexedDB) },
		});
		expect(outcome.outcome).toBe("unsupported");
		expect(loadLegacyState(storage).checked).toBe(false);
	});

	it("tries again next load when reading fails", async () => {
		const { storage, env: runEnv } = env();
		const outcome = await runLegacyImport({
			...runEnv,
			indexedDB: {
				databases: async () => {
					throw new Error("blocked");
				},
				open: indexedDB.open.bind(indexedDB),
			},
		});
		expect(outcome.outcome).toBe("failed");
		expect(loadLegacyState(storage).checked).toBe(false);
	});
});
