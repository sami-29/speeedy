import { CHANGELOG_STAMP } from "./version.ts";

/** Where the browser remembers the last changelog stamp the reader has seen. */
export const CHANGELOG_SEEN_KEY = "speeedy.changelogSeen";

export type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;

/** The last-seen stamp, or null when storage is empty or blocked. */
export function readChangelogSeen(
	storage: KeyValueStorage | null | undefined,
): string | null {
	if (!storage) return null;
	try {
		return storage.getItem(CHANGELOG_SEEN_KEY);
	} catch {
		return null;
	}
}

/** Remembers the stamp now on screen, so the "new" mark clears until CHANGELOG.md changes. */
export function markChangelogSeen(
	storage: KeyValueStorage | null | undefined,
	stamp: string = CHANGELOG_STAMP,
): void {
	if (!storage) return;
	try {
		storage.setItem(CHANGELOG_SEEN_KEY, stamp);
	} catch {
		// Storage can be blocked; the mark clears on the next visit that can write.
	}
}

/**
 * Whether the build's changelog stamp is newer than what the reader has seen. An unknown
 * `dev` stamp, as in unit tests, never shows the mark.
 */
export function hasUnseenChangelog(
	stamp: string,
	seen: string | null,
): boolean {
	if (stamp === "" || stamp === "dev") return false;
	return seen !== stamp;
}
