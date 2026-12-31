import { LibraryError, type LibraryStore } from "#lib/library/store.ts";

/** What a paste in the reader did to the Library: null when the Library was out of reach. */
export type PastedPlace = {
	id: string;
	/** The Library held this text before the paste: Undo leaves it there. */
	duplicate: boolean;
} | null;

/**
 * Undo a paste in the reader: the pasted text leaves the Library, unless it was there before,
 * and the earlier text (`earlierId`, null for one the Library does not hold) is current again.
 * The delete leaves a tombstone, so a pasted text that already went up is deleted from the
 * account too; one that never went up says nothing to it.
 */
export async function undoPaste(
	store: LibraryStore,
	pasted: PastedPlace,
	earlierId: string | null,
): Promise<void> {
	if (pasted && !pasted.duplicate) {
		try {
			await store.deleteDocument(pasted.id);
		} catch (error) {
			// Deleted meanwhile (the Library page in another tab): nothing left to remove.
			if (!(error instanceof LibraryError && error.code === "not-found"))
				throw error;
		}
	}
	await store.setCurrent(earlierId);
}

/**
 * The text a paste on the reader page opens, or null when the paste is not the reader's: one
 * into a field, or made while a dialog is open. The caller rules out Check yourself and a
 * Lesson's practice.
 */
export function pastedText(event: ClipboardEvent): string | null {
	const target = event.target instanceof Element ? event.target : null;
	if (target?.closest("input, textarea, select, [contenteditable], dialog"))
		return null;
	if (document.querySelector("dialog[open], [popover]:popover-open"))
		return null;
	return event.clipboardData?.getData("text/plain") ?? "";
}
