import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import type { LibraryStore } from "../library/store.ts";
import { reconcileRetype } from "./forget.ts";
import { createRetypeStore, type RetypeStore } from "./store.ts";
import {
	placeMaySync,
	recordRetypePlace,
	recordRetypePlaceDeleted,
} from "./sync.ts";

/**
 * Set once something has been kept in the Retype store on this device. Until then there is
 * nothing to remove, so a delete never opens the database for a reader who never used it.
 */
const RETYPE_USED_KEY = "speeedy.retype";

let raw: RetypeStore | undefined;
let instance: RetypeStore | undefined;

/** The store without Sync's recording: what laying synced places over the device uses. */
function unreported(): RetypeStore {
	if (raw) return raw;
	const store = createRetypeStore();
	const wrapped: RetypeStore = {
		...store,
		async savePlace(contentHash, place) {
			// Marked first: a page that closes in between leaves a mark, never an unmarked item.
			writeJson(deviceStorage(), RETYPE_USED_KEY, true);
			return store.savePlace(contentHash, place);
		},
		async addRun(result, at) {
			writeJson(deviceStorage(), RETYPE_USED_KEY, true);
			return store.addRun(result, at);
		},
		close() {
			store.close();
			if (raw === wrapped) raw = undefined;
		},
	};
	raw = wrapped;
	return wrapped;
}

/** The one Retype store of this page, made on first use, without recording settings. */
export function retypeStoreRaw(): RetypeStore {
	return unreported();
}

async function libraryStore(): Promise<LibraryStore | undefined> {
	try {
		const { library } = await import("../library/instance.ts");
		return library();
	} catch {
		return undefined;
	}
}

/** The one Retype store of this page: saving and removing also reach Sync for synced texts. */
export function retypeStore(): RetypeStore {
	if (instance) return instance;
	const base = unreported();
	const wrapped: RetypeStore = {
		...base,
		async savePlace(contentHash, place) {
			const saved = await base.savePlace(contentHash, place);
			if (saved) {
				const store = await libraryStore();
				if (store !== undefined)
					try {
						if (await placeMaySync(store, contentHash))
							await recordRetypePlace(store, contentHash, place);
					} catch {
						// The place is kept here; the next save or pass records it.
					}
			}
			return saved;
		},
		async removePlace(contentHash) {
			await base.removePlace(contentHash);
			const store = await libraryStore();
			if (store !== undefined)
				try {
					if (await placeMaySync(store, contentHash))
						await recordRetypePlaceDeleted(store, contentHash);
				} catch {
					// The next Sync pass or delete reconciles it.
				}
		},
		close() {
			base.close();
			if (instance === wrapped) instance = undefined;
		},
	};
	instance = wrapped;
	return wrapped;
}

const used = () => {
	const storage = deviceStorage();
	// Storage that can't be read can't say "never": look.
	return storage === undefined || readJson(storage, RETYPE_USED_KEY) === true;
};

/** Removes the Retype places of documents that are gone, if any were ever kept. */
export async function reconcileRetypePlaces(
	store: Pick<LibraryStore, "list" | "tombstones">,
): Promise<void> {
	if (!used()) return;
	await reconcileRetype({ store: retypeStore(), library: store });
}
