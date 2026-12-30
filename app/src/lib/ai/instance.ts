import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import type { LibraryStore } from "../library/store.ts";
import { type AiCache, createAiCache } from "./cache.ts";
import { reconcileQuizzes } from "./forget.ts";

/**
 * Set once something has been kept in the AI cache on this device. Until then there is
 * nothing to remove, so a delete never opens the database for a reader who never used it.
 */
export const AI_CACHE_USED_KEY = "speeedy.ai.cache";

let instance: AiCache | undefined;

/** The one AI cache of this page, made on first use. */
export function aiCache(): AiCache {
	if (instance) return instance;
	const cache = createAiCache();
	instance = {
		...cache,
		async put(item) {
			// Marked first: a page that closes in between leaves a mark, never an unmarked item.
			writeJson(deviceStorage(), AI_CACHE_USED_KEY, true);
			return cache.put(item);
		},
	};
	return instance;
}

const used = () => {
	const storage = deviceStorage();
	// Storage that can't be read can't say "never": look.
	return storage === undefined || readJson(storage, AI_CACHE_USED_KEY) === true;
};

/** Removes the saved quizzes of documents that are gone, if any were ever kept. */
export async function reconcileSavedQuizzes(
	store: Pick<LibraryStore, "list" | "tombstones">,
): Promise<void> {
	if (!used()) return;
	await reconcileQuizzes({ cache: aiCache(), store });
}
