import { isRecord, readJson, writeJson } from "../device-storage.ts";

/**
 * Whether Check yourself is offered, remembered on this device. One flag, never text; it is
 * never sent anywhere and never synced.
 */
export const CHECK_PREFS_KEY = "speeedy.check";

/** The saved choice. Anything missing, damaged or out of reach reads as on. */
export function loadCheckOffered(
	storage: Pick<Storage, "getItem"> | undefined,
): boolean {
	const saved = readJson(storage, CHECK_PREFS_KEY);
	return !(isRecord(saved) && saved.offered === false);
}

/** Keep the choice. A blocked or full store is not an error: it lasts for this visit only. */
export function saveCheckOffered(
	storage: Pick<Storage, "setItem"> | undefined,
	offered: boolean,
): void {
	writeJson(storage, CHECK_PREFS_KEY, { offered });
}
