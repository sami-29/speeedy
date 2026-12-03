import { blockText, type Document } from "@speeedy/contracts";
import type { DocumentMeta, LibraryStore } from "./store.ts";

/** What a Recent card's one tap does, as 1.x worded it. */
export type CardAction =
	| { kind: "start" }
	| { kind: "resume"; percent: number }
	| { kind: "again" };

export function cardAction(progress: number): CardAction {
	if (progress <= 0) return { kind: "start" };
	if (progress >= 1) return { kind: "again" };
	// A started text is never 0%, and an unfinished one never 100%.
	return {
		kind: "resume",
		percent: Math.min(99, Math.max(1, Math.round(progress * 100))),
	};
}

export function wordCount(document: Document): number {
	let count = 0;
	for (const block of document.blocks) {
		count += blockText(block).match(/\S+/g)?.length ?? 0;
	}
	return count;
}

/** The document the reader had last: the one read, or else added, most recently. */
export async function latestDocument(
	store: Pick<LibraryStore, "list">,
): Promise<DocumentMeta | null> {
	return (await store.list())[0] ?? null;
}
