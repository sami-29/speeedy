/**
 * Opens a Library document in the reader that is already on screen: the Command Palette
 * changes the current document while on /reader, where navigating to the same page would
 * leave the old text mounted.
 */
let listener: (() => void) | undefined;

/** Registers the mounted reader. Returns what stops listening. */
export function listenForOpenDocument(handler: () => void): () => void {
	listener = handler;
	return () => {
		if (listener === handler) listener = undefined;
	};
}

/** Tells the mounted reader to open the Library's current document; false when none is mounted. */
export function requestOpenDocument(): boolean {
	if (!listener) return false;
	listener();
	return true;
}
