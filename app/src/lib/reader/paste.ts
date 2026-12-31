import { LibraryError, type LibraryStore } from "#lib/library/store.ts";

/** A text the Library holds: its ID, and the text it was opened as. */
export type KeptText = { id: string; contentHash: string };

/** What a paste in the reader did to the Library: null when the Library was out of reach. */
export type PastedPlace =
	| (KeptText & {
			/** The Library held this text before the paste: Undo leaves it there. */
			duplicate: boolean;
	  })
	| null;

/**
 * Undo a paste in the reader: the pasted text leaves the Library, unless it was there before,
 * and the earlier text (null for one the Library does not hold) is current again. Returns the
 * ID it is current under, which Sync may have changed since.
 *
 * The delete leaves a tombstone, so a pasted text that already went up is deleted from the
 * account too; one that never went up says nothing to it. A pasted text Sync has moved to
 * another ID stays: Sync moves a new text only onto the account's copy of it, which another
 * device may be reading. When it throws, the pasted text is still in the Library.
 */
export async function undoPaste(
	store: LibraryStore,
	pasted: PastedPlace,
	earlier: KeptText | null,
): Promise<string | null> {
	const current = await store.setCurrent(
		earlier?.id ?? null,
		earlier?.contentHash,
	);
	if (pasted && !pasted.duplicate) {
		try {
			await store.deleteDocument(pasted.id, pasted.contentHash);
		} catch (error) {
			// Moved, or deleted meanwhile (the Library page in another tab): nothing to remove.
			if (!(error instanceof LibraryError && error.code === "not-found"))
				throw error;
		}
	}
	return current;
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
