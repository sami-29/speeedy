import { deviceStorage } from "../device-storage.ts";
import { libraryChanged, watchWrites } from "../sync/changes.ts";
import { recoverPendingPosition } from "./pending-position.ts";
import { createLibraryStore, type LibraryStore } from "./store.ts";
import { recoverPendingSpeeds } from "./text-speed-saver.ts";

let instance: LibraryStore | undefined;

/**
 * The one Library of this page. Created on first use, in the browser only. Each write the
 * reader makes is reported to Sync, which pushes it when the time comes.
 */
export function library(): LibraryStore {
	instance ??= watchWrites(createLibraryStore(), libraryChanged);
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
