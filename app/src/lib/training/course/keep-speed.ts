import { deviceStorage } from "#lib/device-storage.ts";
import { library } from "#lib/library/instance.ts";
import type { LibraryStore } from "#lib/library/store.ts";
import { loadReaderSettings, saveReaderSettings } from "#lib/reader/prefs.ts";
import { recordReaderSettings } from "#lib/reader/synced-settings.ts";
import { clampWpm } from "#lib/reader/wpm.ts";

type Kept = Pick<Storage, "getItem" | "setItem">;

/** The reader's saved speed. */
export const savedSpeed = (storage: Kept | undefined = deviceStorage()) =>
	loadReaderSettings(storage).wpm;

/**
 * The one way a Lesson 5 speed becomes the reader's own: kept on this device and in the
 * Library for Sync, as when the reader changes their speed in the reader.
 */
export async function keepSpeed(
	wpm: number,
	storage: Kept | undefined = deviceStorage(),
	store: Pick<LibraryStore, "setSetting"> = library(),
): Promise<void> {
	const before = loadReaderSettings(storage);
	const change = { wpm: clampWpm(wpm) };
	// The Library first: if it fails, the saved speed is still the old one, so trying again
	// still finds a change to record for Sync.
	await recordReaderSettings(store, before, change);
	saveReaderSettings(storage, { ...before, ...change });
}
