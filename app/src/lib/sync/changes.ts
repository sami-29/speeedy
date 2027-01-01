import type { LibraryStore } from "../library/store.ts";
import type { ChangeReason } from "./controller.ts";

// The Library's writes, as Sync hears of them. Only the reader's own writes are listed: Sync's
// (applySync, receiveDocument, applyRemotePosition) would otherwise start the next pass.

const WRITES = {
	addDocument: "import",
	restore: "import",
	deleteDocument: "delete",
	restoreDocument: "delete",
	rename: "rename",
	setLanguageOverride: "rename",
	setDeviceOnly: "rename",
	savePosition: "position",
	// A text's own speed is part of its record, as its title is.
	setTextSpeed: "rename",
	setSetting: "settings",
	// Sync's own, but a rename that settles a clash of theme names must go up (ticket 98).
	reviseSetting: "settings",
	setDailyGoal: "settings",
	addSession: "session-end",
	addTrainingResult: "session-end",
} as const satisfies Partial<Record<keyof LibraryStore, ChangeReason>>;

type Write = keyof typeof WRITES;

/** The same Library, which tells `notify` about each write once it has landed. */
export function watchWrites(
	store: LibraryStore,
	notify: (reason: ChangeReason) => void,
): LibraryStore {
	const watched = { ...store };
	for (const name of Object.keys(WRITES) as Write[]) {
		const write = store[name] as (...args: unknown[]) => Promise<unknown>;
		(watched[name] as (...args: unknown[]) => Promise<unknown>) = async (
			...args: unknown[]
		) => {
			const result = await write(...args);
			notify(WRITES[name]);
			return result;
		};
	}
	return watched;
}

/** What the Library's writes reach: Sync, once it runs on this page. */
export type LibraryListener = {
	changed(reason: ChangeReason): void;
	hold(): () => void;
};

let listener: LibraryListener | undefined;

/** Where the page's Library reports its writes and the reader's pauses. */
export function libraryChanged(reason: ChangeReason): void {
	listener?.changed(reason);
}

/**
 * Holds Sync's pushes (a delete's Undo window) until the returned function is called.
 * Before Sync runs there is nothing to hold.
 */
export function holdSync(): () => void {
	return listener?.hold() ?? (() => undefined);
}

/** Sync listens here. One listener: the page has one Sync. Returns a function that stops. */
export function connectLibrary(given: LibraryListener): () => void {
	listener = given;
	return () => {
		if (listener === given) listener = undefined;
	};
}
