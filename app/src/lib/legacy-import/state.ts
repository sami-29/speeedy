import { isRecord, readJson, writeJson } from "../device-storage.ts";

/** What 2.0 remembers about the 1.x import, on this device: it ran once, and the notice is dismissed for good. */
export const LEGACY_STATE_KEY = "speeedy.legacy";

export type LegacyState = {
	/** The import ran to its end, or found nothing to run. It never runs again. */
	checked: boolean;
	/** 1.x data was found, so the notice has something to say. */
	found: boolean;
	/** How many 1.x documents are in the Library after the import. */
	brought: number;
	/** The reader dismissed the notice. */
	dismissed: boolean;
};

/** The saved state. Anything missing, damaged or out of reach reads as never run. */
export function loadLegacyState(
	storage: Pick<Storage, "getItem"> | undefined,
): LegacyState {
	const saved = readJson(storage, LEGACY_STATE_KEY);
	const state = isRecord(saved) ? saved : {};
	return {
		checked: state.checked === true,
		found: state.found === true,
		brought:
			typeof state.brought === "number" && state.brought > 0
				? Math.floor(state.brought)
				: 0,
		dismissed: state.dismissed === true,
	};
}

export function saveLegacyState(
	storage: Pick<Storage, "setItem"> | undefined,
	state: LegacyState,
): void {
	writeJson(storage, LEGACY_STATE_KEY, state);
}

/** The notice has something to say and has not been dismissed. */
export function noticeVisible(state: LegacyState): boolean {
	return state.found && !state.dismissed;
}

/** Dismiss the notice for good. */
export function dismissNotice(
	storage: Pick<Storage, "getItem" | "setItem"> | undefined,
): LegacyState {
	const next = { ...loadLegacyState(storage), dismissed: true };
	saveLegacyState(storage, next);
	return next;
}
