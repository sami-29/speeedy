import type {
	DocumentMeta,
	LibraryStore,
	Tombstone,
} from "../library/store.ts";
import { UNDO_MS } from "../library/store.ts";
import type { RetypeStore } from "./store.ts";

/**
 * A Retype place stays while a document with its content hash is in the Library, or was
 * deleted so recently that Undo can bring it back. Everything else goes.
 *
 * Every path that removes a document (a delete, another device's delete through Sync, a
 * sign-out that removes the synced Library) ends in this comparison, and so does a sweep at
 * start-up, which catches a page that closed before it ran. Two documents with the same
 * text share a hash, so removing one leaves the other's place.
 */

type Reader = {
	list(): Promise<Pick<DocumentMeta, "contentHash">[]>;
	tombstones(): Promise<Pick<Tombstone, "contentHash" | "undoUntil">[]>;
};

/**
 * Removes the Retype places of every document that is gone. When the Library can't be read
 * it removes nothing, and it never throws: a failing small database must not break reading,
 * deleting or signing out.
 */
export async function reconcileRetype({
	store,
	library,
	now = Date.now,
}: {
	store: Pick<RetypeStore, "removePlacesExcept">;
	library: Reader;
	now?: () => number;
}): Promise<void> {
	try {
		const [documents, tombstones] = await Promise.all([
			library.list(),
			library.tombstones(),
		]);
		const at = now();
		const keep = new Set(documents.map((each) => each.contentHash));
		for (const each of tombstones) {
			if (each.undoUntil !== undefined && each.undoUntil > at)
				keep.add(each.contentHash);
		}
		await store.removePlacesExcept(keep);
	} catch {
		// Nothing was read, or nothing could be removed: the next removal or start-up tries again.
	}
}

/** How long a removal waits for the small database before it goes on without it. */
const WAIT_MS = 2_000;

/** A delete's Undo window over, with a moment to spare for a slow clock. */
const AFTER_UNDO_MS = UNDO_MS + 500;

/**
 * The same Library, which tidies the Retype places after each removal. `reconcile` must be
 * safe to call at any time. Nothing here changes what a Library call does or throws.
 */
export function forgettingRetype(
	store: LibraryStore,
	{ reconcile }: { reconcile: () => Promise<void> },
): LibraryStore {
	const settle = async () => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				Promise.resolve().then(reconcile),
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, WAIT_MS);
				}),
			]);
		} catch {
			// A failing store is not a failed removal.
		} finally {
			clearTimeout(timer);
		}
	};
	const later = () => {
		void Promise.resolve()
			.then(reconcile)
			.catch(() => undefined);
	};
	return {
		...store,
		async deleteDocument(id, contentHash) {
			const removed = await store.deleteDocument(id, contentHash);
			// Undo can still bring it back: look again once that window is over.
			later();
			setTimeout(later, AFTER_UNDO_MS);
			return removed;
		},
		async applySync(writes, removals) {
			await store.applySync(writes, removals);
			if (writes.some((each) => each.kind === "remove-document"))
				await settle();
		},
		async removeSynced(account, expected) {
			const removed = await store.removeSynced(account, expected);
			if (removed > 0) await settle();
			return removed;
		},
	};
}
