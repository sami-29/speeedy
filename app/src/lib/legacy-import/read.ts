import type { LegacyPayload } from "./types.ts";

export const LEGACY_DB_NAME = "speeedy-db";
const LEGACY_PROFILE_KEY = "user-profile";
const LEGACY_LAST_DOCUMENT_KEY = "speeedy:last-doc-id";

/** What the reader needs of `indexedDB`: `databases()` is missing before Chrome 72, Safari 14 and Firefox 126. */
export type LegacyFactory = Pick<IDBFactory, "open"> & {
	databases?: IDBFactory["databases"];
};

export type LegacyRead =
	| { status: "unsupported" }
	| { status: "absent" }
	| { status: "found"; payload: LegacyPayload };

const wait = <T>(request: IDBRequest<T>): Promise<T> =>
	new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

/**
 * Open the database as it stands. No version is given, so an existing database opens at
 * its own. If it turns out not to exist (it was removed since `databases()` listed it) the
 * open would create it, so that upgrade is aborted and nothing is left behind.
 */
function open(factory: LegacyFactory): Promise<IDBDatabase | null> {
	return new Promise((resolve, reject) => {
		const request = factory.open(LEGACY_DB_NAME);
		let created = false;
		request.onupgradeneeded = () => {
			created = true;
			request.transaction?.abort();
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => {
			if (created) resolve(null);
			else reject(request.error);
		};
		request.onblocked = () => reject(new Error("The 1.x database is blocked."));
	});
}

/**
 * Read the 1.x `speeedy-db` and nothing else: every transaction is read-only, the database
 * is opened only after `indexedDB.databases()` lists it, and it is closed again. The rows
 * are handed on as they are, unchecked.
 */
export async function readLegacyDatabase(env: {
	indexedDB: LegacyFactory | undefined;
	storage: Pick<Storage, "getItem"> | undefined;
}): Promise<LegacyRead> {
	const factory = env.indexedDB;
	if (!factory || typeof factory.databases !== "function") {
		return { status: "unsupported" };
	}
	const listed = await factory.databases();
	if (!listed.some((entry) => entry.name === LEGACY_DB_NAME)) {
		return { status: "absent" };
	}
	const db = await open(factory);
	if (!db) return { status: "absent" };
	try {
		const stores = (["profile", "documents"] as const).filter((name) =>
			db.objectStoreNames.contains(name),
		);
		let documents: unknown[] = [];
		let profile: unknown = null;
		if (stores.length > 0) {
			const tx = db.transaction(stores, "readonly");
			const pending = {
				documents: stores.includes("documents")
					? wait(tx.objectStore("documents").getAll())
					: Promise.resolve([] as unknown[]),
				profile: stores.includes("profile")
					? wait(tx.objectStore("profile").get(LEGACY_PROFILE_KEY))
					: Promise.resolve(undefined),
			};
			documents = (await pending.documents) as unknown[];
			profile = (await pending.profile) ?? null;
		}
		let lastDocumentId: string | null = null;
		try {
			const saved = env.storage?.getItem(LEGACY_LAST_DOCUMENT_KEY);
			lastDocumentId = typeof saved === "string" && saved !== "" ? saved : null;
		} catch {
			// localStorage out of reach: /reader opens the newest document instead.
		}
		return { status: "found", payload: { documents, profile, lastDocumentId } };
	} finally {
		db.close();
	}
}
