import { forgettingQuizzes } from "../ai/forget.ts";
import { reconcileSavedQuizzes } from "../ai/instance.ts";
import { deviceStorage } from "../device-storage.ts";
import { forgettingRetype } from "../retype/forget.ts";
import { reconcileRetypePlaces, retypeStoreRaw } from "../retype/instance.ts";
import { syncingRetype } from "../retype/sync.ts";
import { libraryChanged, watchWrites } from "../sync/changes.ts";
import { recoverPendingPosition } from "./pending-position.ts";
import { createLibraryStore, type LibraryStore } from "./store.ts";
import { recoverPendingSpeeds } from "./text-speed-saver.ts";

let instance: LibraryStore | undefined;

/** How long after the Library opens the saved quizzes and retype places of removed documents are swept. */
const SWEEP_AFTER_MS = 5_000;

/**
 * The one Library of this page. Created on first use, in the browser only. Each write the
 * reader makes is reported to Sync, which pushes it when the time comes, and each removal of a
 * document takes its saved quizzes and Retype place with it.
 */
export function library(): LibraryStore {
	if (!instance) {
		let made: LibraryStore;
		const forgetting = forgettingRetype(
			forgettingQuizzes(watchWrites(createLibraryStore(), libraryChanged), {
				reconcile: () => reconcileSavedQuizzes(made),
			}),
			{ reconcile: () => reconcileRetypePlaces(made) },
		);
		made = syncingRetype(forgetting, { retype: () => retypeStoreRaw() });
		instance = made;
		// A page that closed before a removal finished leaves data behind: sweep it.
		if (typeof window !== "undefined")
			setTimeout(() => {
				void reconcileSavedQuizzes(made);
				void reconcileRetypePlaces(made);
			}, SWEEP_AFTER_MS);
	}
	return instance;
}

let recovered: Promise<void> | undefined;

/**
 * Settles once a Position and Text Speeds the last page left pending (a refresh or a closed
 * tab right after a pause or a speed change) are back in the Library. Once per page: this page
 * writes its own through the savers. Await it before reading a Position or a Text Speed.
 */
export function recoverPositions(): Promise<void> {
	recovered ??= Promise.all([
		recoverPendingPosition(deviceStorage(), library()),
		recoverPendingSpeeds(deviceStorage(), library()),
	])
		.then(() => undefined)
		.catch(() => undefined);
	return recovered;
}
