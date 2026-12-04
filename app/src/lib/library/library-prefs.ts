import { isRecord, readJson, writeJson } from "../device-storage.ts";
import { loadReaderSettings, saveReaderSettings } from "../reader/prefs.ts";

/**
 * The Library's own choices, remembered on this device and not synced: how the documents
 * are shown, and whether the first visit has had its one line about the dyslexia font.
 */
export const LIBRARY_PREFS_KEY = "speeedy.library";

export type LibraryView = "cards" | "table";

export type LibraryPrefs = {
	view: LibraryView;
	/** The first visit is spent: the line is not shown again. */
	dyslexiaOffered: boolean;
};

type PrefsStorage = Pick<Storage, "getItem" | "setItem">;

export function loadLibraryPrefs(
	storage: Pick<PrefsStorage, "getItem"> | undefined,
): LibraryPrefs {
	const stored = readJson(storage, LIBRARY_PREFS_KEY);
	const value = isRecord(stored) ? stored : {};
	return {
		view: value.view === "table" ? "table" : "cards",
		dyslexiaOffered: value.dyslexiaOffered === true,
	};
}

function save(storage: PrefsStorage | undefined, patch: Partial<LibraryPrefs>) {
	writeJson(storage, LIBRARY_PREFS_KEY, {
		...loadLibraryPrefs(storage),
		...patch,
	});
}

export function saveLibraryView(
	storage: PrefsStorage | undefined,
	view: LibraryView,
): void {
	save(storage, { view });
}

/**
 * Whether to offer the dyslexia font now: only on the first visit to the Library, only if it
 * is empty and the font is off. Asking spends the first visit, whatever the answer.
 */
export function takeDyslexiaOffer(
	storage: PrefsStorage | undefined,
	{ empty }: { empty: boolean },
): boolean {
	// Where nothing can be saved, the line could not be shown just once.
	if (!storage || loadLibraryPrefs(storage).dyslexiaOffered) return false;
	save(storage, { dyslexiaOffered: true });
	return (
		loadLibraryPrefs(storage).dyslexiaOffered &&
		empty &&
		!loadReaderSettings(storage).dyslexiaFont
	);
}

/** Switch the reading text to the dyslexia-friendly font. It is a reader setting. */
export function turnOnDyslexiaFont(storage: PrefsStorage | undefined): void {
	saveReaderSettings(storage, {
		...loadReaderSettings(storage),
		dyslexiaFont: true,
	});
}
