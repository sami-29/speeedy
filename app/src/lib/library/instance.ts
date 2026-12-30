import { forgettingQuizzes } from "../ai/forget.ts";
import { reconcileSavedQuizzes } from "../ai/instance.ts";
import { deviceStorage } from "../device-storage.ts";
import { libraryChanged, watchWrites } from "../sync/changes.ts";
import { recoverPendingPosition } from "./pending-position.ts";
import { createLibraryStore, type LibraryStore } from "./store.ts";

let instance: LibraryStore | undefined;

/** How long after the Library opens the saved quizzes of removed documents are swept. */
const SWEEP_AFTER_MS = 5_000;

/**
 * The one Library of this page. Created on first use, in the browser only. Each write the
 * reader makes is reported to Sync, which pushes it when the time comes, and each removal of a
 * document takes its saved quizzes with it.
 */
export function library(): LibraryStore {
	if (!instance) {
		const made = forgettingQuizzes(
			watchWrites(createLibraryStore(), libraryChanged),
			{ reconcile: () => reconcileSavedQuizzes(made) },
		);
		instance = made;
		// A page that closed before a removal finished leaves quizzes behind: sweep them.
		if (typeof window !== "undefined")
			setTimeout(() => void reconcileSavedQuizzes(made), SWEEP_AFTER_MS);
	}
	return instance;
}

let recovered: Promise<void> | undefined;

/**
 * Settles once a Position the last page left pending (a refresh or a closed tab right after
 * a pause) is back in the Library. Once per page: this page writes its own Positions through
 * the saver. Await it before reading a Position.
 */
export function recoverPositions(): Promise<void> {
	recovered ??= recoverPendingPosition(deviceStorage(), library()).catch(
		() => undefined,
	);
	return recovered;
}
