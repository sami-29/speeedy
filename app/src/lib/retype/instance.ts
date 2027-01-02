import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import type { LibraryStore } from "../library/store.ts";
import { reconcileRetype } from "./forget.ts";
import { createRetypeStore, type RetypeStore } from "./store.ts";

/**
 * Set once something has been kept in the Retype store on this device. Until then there is
 * nothing to remove, so a delete never opens the database for a reader who never used it.
 */
const RETYPE_USED_KEY = "speeedy.retype";

let instance: RetypeStore | undefined;

/** The one Retype store of this page, made on first use. */
export function retypeStore(): RetypeStore {
	if (instance) return instance;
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
