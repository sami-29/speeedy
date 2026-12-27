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

export const CHECK_WAYS = ["type", "blanks", "think"] as const;
export type CheckWay = (typeof CHECK_WAYS)[number];

const WAY_KEY = "speeedy.check.way";

export function loadCheckWay(
	storage: Pick<Storage, "getItem"> | undefined,
): CheckWay {
	const saved = readJson(storage, WAY_KEY);
	return CHECK_WAYS.find((way) => way === saved) ?? "type";
}

export function saveCheckWay(
	storage: Pick<Storage, "setItem"> | undefined,
	way: CheckWay,
) {
	writeJson(storage, WAY_KEY, way);
}
