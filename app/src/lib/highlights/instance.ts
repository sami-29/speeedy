import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import type { LibraryStore } from "../library/store.ts";
import { reconcileHighlights } from "./forget.ts";
import { createHighlightStore, type HighlightStore } from "./store.ts";

/**
 * Set once a Highlight has been saved on this device. Until then a delete never opens
 * the Highlights database for a reader who has never highlighted anything.
 */
const HIGHLIGHTS_USED_KEY = "speeedy.highlights.used";

let instance: HighlightStore | undefined;

/** The one Highlights store of this page, created on first use. */
export function highlightStore(): HighlightStore {
	if (instance) return instance;
	const store = createHighlightStore();
	const markUsed = () => writeJson(deviceStorage(), HIGHLIGHTS_USED_KEY, true);
	instance = {
		...store,
		async put(highlight) {
			// Marked first: a tab closing mid-write leaves a mark, never an unmarked Highlight.
			markUsed();
			return store.put(highlight);
		},
		async replaceForHash(contentHash, removeIds, upsert) {
			markUsed();
			return store.replaceForHash(contentHash, removeIds, upsert);
		},
	};
	return instance;
}

const used = () => {
	const storage = deviceStorage();
	// Storage that cannot be read cannot say "never": look.
	return (
		storage === undefined || readJson(storage, HIGHLIGHTS_USED_KEY) === true
	);
};

/** Removes Highlights of documents that are gone, if any were ever kept. */
export async function reconcileSavedHighlights(
	store: Pick<LibraryStore, "list" | "tombstones">,
): Promise<void> {
	if (!used()) return;
	await reconcileHighlights({ highlights: highlightStore(), store });
}
