import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, describe, expect, it } from "vitest";
import { readLegacyDatabase } from "../src/lib/legacy-import/read.ts";

const NAME = "speeedy-db";

/** The 1.x database as `storage-service.ts` builds it: version 2, a `profile` and a `documents` store. */
async function build1x(
	version: 1 | 2,
	rows: { profile?: unknown; documents?: unknown[] },
) {
	const db = await openDB(NAME, version, {
		upgrade(upgrading) {
			upgrading.createObjectStore("profile");
			if (version === 2) {
				upgrading.createObjectStore("documents", { keyPath: "id" });
			}
		},
	});
	if (rows.profile !== undefined)
		await db.put("profile", rows.profile, "user-profile");
	for (const row of rows.documents ?? []) await db.put("documents", row);
	db.close();
}

async function snapshot() {
	const db = await openDB(NAME);
	const taken = {
		version: db.version,
		stores: [...db.objectStoreNames],
		profile: await db.getAll("profile"),
		documents: db.objectStoreNames.contains("documents")
			? await db.getAll("documents")
			: [],
	};
	db.close();
	return taken;
}

const noStorage = { getItem: () => null };

afterEach(async () => {
	await new Promise<void>((resolve) => {
		const request = indexedDB.deleteDatabase(NAME);
		request.onsuccess = () => resolve();
		request.onerror = () => resolve();
		request.onblocked = () => resolve();
	});
});

/** A factory that records every open and every transaction mode. */
function spyOnFactory() {
	const opens: unknown[][] = [];
	const modes: string[] = [];
	return {
		opens,
		modes,
		factory: {
			databases: () => indexedDB.databases(),
			open: (...args: [string, number?]) => {
				opens.push(args);
				const request = indexedDB.open(...(args as [string]));
				request.addEventListener("success", () => {
					const db = request.result;
					const transaction = db.transaction.bind(db);
					db.transaction = ((...inner: Parameters<typeof transaction>) => {
						modes.push(String(inner[1] ?? "readonly"));
						return transaction(...inner);
					}) as typeof db.transaction;
				});
				return request;
			},
		},
	};
}

describe("finding the 1.x database", () => {
	it("says so when this browser cannot list databases, and opens nothing", async () => {
		const opens: unknown[] = [];
		const result = await readLegacyDatabase({
			indexedDB: { open: ((...args: unknown[]) => opens.push(args)) as never },
			storage: noStorage,
		});
		expect(result).toEqual({ status: "unsupported" });
		expect(opens).toEqual([]);
	});

	it("says so when there is no IndexedDB at all", async () => {
		expect(
			await readLegacyDatabase({ indexedDB: undefined, storage: noStorage }),
		).toEqual({ status: "unsupported" });
	});

	it("does not open, and so does not create, a database that is not there", async () => {
		const spy = spyOnFactory();
		const result = await readLegacyDatabase({
			indexedDB: spy.factory,
			storage: noStorage,
		});
		expect(result).toEqual({ status: "absent" });
		expect(spy.opens).toEqual([]);
		const names = (await indexedDB.databases()).map((db) => db.name);
		expect(names).not.toContain(NAME);
	});

	it("does not leave a database behind when it vanished between the check and the open", async () => {
		const liar = {
			databases: async () => [{ name: NAME, version: 2 }],
			open: (...args: [string, number?]) =>
				indexedDB.open(...(args as [string])),
		};
		const result = await readLegacyDatabase({
			indexedDB: liar,
			storage: noStorage,
		});
		expect(result).toEqual({ status: "absent" });
		const names = (await indexedDB.databases()).map((db) => db.name);
		expect(names).not.toContain(NAME);
	});

	it("ignores other databases", async () => {
		const other = await openDB("something-else", 1, {
			upgrade: (db) => void db.createObjectStore("x"),
		});
		other.close();
		const result = await readLegacyDatabase({
			indexedDB,
			storage: noStorage,
		});
		expect(result).toEqual({ status: "absent" });
		indexedDB.deleteDatabase("something-else");
	});
});

describe("reading it", () => {
	const profile = {
		id: "p",
		displayName: "Reader",
		goals: { type: "minutes", target: 15 },
	};
	const documents = [
		{
			id: "a",
			title: "A",
			text: "one two three",
			savedAt: "2026-01-01T00:00:00.000Z",
		},
		{
			id: "b",
			title: "B",
			text: "four five six",
			savedAt: "2026-01-02T00:00:00.000Z",
		},
	];

	it("returns the documents, the profile and the last document id", async () => {
		await build1x(2, { profile, documents });
		const result = await readLegacyDatabase({
			indexedDB,
			storage: {
				getItem: (key) => (key === "speeedy:last-doc-id" ? "b" : null),
			},
		});
		expect(result.status).toBe("found");
		if (result.status !== "found") return;
		expect(result.payload.profile).toEqual(profile);
		expect(result.payload.lastDocumentId).toBe("b");
		expect(
			[...result.payload.documents].sort((x, y) =>
				String((x as { id: string }).id).localeCompare(
					String((y as { id: string }).id),
				),
			),
		).toEqual(documents);
	});

	it("has no last document when none was kept, or storage is out of reach", async () => {
		await build1x(2, { profile, documents });
		const result = await readLegacyDatabase({ indexedDB, storage: undefined });
		expect(
			result.status === "found" && result.payload.lastDocumentId,
		).toBeNull();
	});

	it("reads a version 1 database, which has no documents store", async () => {
		await build1x(1, { profile });
		const result = await readLegacyDatabase({ indexedDB, storage: noStorage });
		expect(result.status).toBe("found");
		if (result.status !== "found") return;
		expect(result.payload.documents).toEqual([]);
		expect(result.payload.profile).toEqual(profile);
	});

	it("reads a database with documents and no profile", async () => {
		await build1x(2, { documents });
		const result = await readLegacyDatabase({ indexedDB, storage: noStorage });
		expect(result.status).toBe("found");
		if (result.status !== "found") return;
		expect(result.payload.profile).toBeNull();
		expect(result.payload.documents).toHaveLength(2);
	});

	it("hands damaged rows on as they are: checking them is the import's work", async () => {
		await build1x(2, { profile, documents: [{ id: "x", title: 4 }] });
		const result = await readLegacyDatabase({ indexedDB, storage: noStorage });
		expect(result.status === "found" && result.payload.documents).toEqual([
			{ id: "x", title: 4 },
		]);
	});

	it("opens without a version, with read-only transactions, and changes nothing", async () => {
		await build1x(2, { profile, documents });
		const before = await snapshot();
		const spy = spyOnFactory();
		await readLegacyDatabase({ indexedDB: spy.factory, storage: noStorage });
		expect(spy.opens).toEqual([[NAME]]);
		expect(spy.modes.length).toBeGreaterThan(0);
		expect(spy.modes.every((mode) => mode === "readonly")).toBe(true);
		expect(await snapshot()).toEqual(before);
		expect(before.version).toBe(2);
	});

	it("does not hold the database open afterwards", async () => {
		await build1x(2, { profile, documents });
		await readLegacyDatabase({ indexedDB, storage: noStorage });
		// A held connection would block this delete until it closed.
		const deleted = await new Promise<string>((resolve) => {
			const request = indexedDB.deleteDatabase(NAME);
			request.onsuccess = () => resolve("deleted");
			request.onblocked = () => resolve("blocked");
			request.onerror = () => resolve("error");
		});
		expect(deleted).toBe("deleted");
	});
});
