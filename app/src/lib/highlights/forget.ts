import type {
	DocumentMeta,
	LibraryStore,
	Tombstone,
} from "../library/store.ts";
import { UNDO_MS } from "../library/store.ts";
import type { HighlightStore } from "./store.ts";

/**
 * Highlights follow their text: deleted with it, kept through its Undo window so Undo
 * brings them back, and removed by a Sync delete or a sign-out that removes the synced
 * Library. A start-up sweep catches a page that closed before the Undo window elapsed.
 */

type LibraryReader = {
	list(): Promise<Pick<DocumentMeta, "contentHash">[]>;
	tombstones(): Promise<Pick<Tombstone, "contentHash" | "undoUntil">[]>;
};

/**
 * Removes Highlights of every document that is gone (past Undo). Never throws, and removes
 * nothing when the Library cannot be read.
 */
export async function reconcileHighlights({
	highlights,
	store,
	now = Date.now,
}: {
	highlights: HighlightStore;
	store: LibraryReader;
	now?: () => number;
}): Promise<void> {
	try {
		const [documents, tombstones] = await Promise.all([
			store.list(),
			store.tombstones(),
		]);
		const at = now();
		const keep = new Set(documents.map((each) => each.contentHash));
		for (const each of tombstones) {
			if (each.undoUntil !== undefined && each.undoUntil > at) {
				keep.add(each.contentHash);
			}
		}
		await highlights.removeExcept(keep);
	} catch {
		// Nothing was read, or nothing could be removed: the next removal or start-up tries again.
	}
}

/** How long a removal waits for the Highlights database before going on without it. */
const WAIT_MS = 2_000;

/** A delete's Undo window over, with a moment to spare for a slow clock. */
const AFTER_UNDO_MS = UNDO_MS + 500;

/**
 * Wraps a `LibraryStore` so document deletions (after Undo), Sync document removals, and
 * synced-Library sign-out wipes reconcile the Highlights database.
 */
export function forgettingHighlights(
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
			// A failing Highlights database must not break document removal or sign-out.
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
			// Undo can still bring it back: sweep again once that window is over.
			later();
			setTimeout(later, AFTER_UNDO_MS);
			return removed;
		},
		async applySync(writes, removals) {
			await store.applySync(writes, removals);
			if (writes.some((each) => each.kind === "remove-document")) {
				await settle();
			}
		},
		async removeSynced(account, expected) {
			const removed = await store.removeSynced(account, expected);
			if (removed > 0) await settle();
			return removed;
		},
	};
}
