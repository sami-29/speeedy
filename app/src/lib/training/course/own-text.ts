import { wordCount } from "#lib/library/recent.ts";
import type { LibraryStore } from "#lib/library/store.ts";

/** Long enough for a minute of skimming and two of reading. */
export const OWN_TEXT_MIN_WORDS = 600;
/** The Library keeps no word counts, so only this many of the latest texts are counted. */
const LOOKED_AT = 10;
const OFFERED = 3;

/** `words` is what is left to read: a finished text starts over, so all of it counts. */
export type OwnText = { id: string; title: string; words: number };

/**
 * The reader's own latest texts that are long enough for Lesson 5, newest first. Texts not
 * downloaded to this device are skipped without being fetched.
 */
export async function ownTexts(
	store: Pick<LibraryStore, "list" | "load">,
	minWords = OWN_TEXT_MIN_WORDS,
): Promise<OwnText[]> {
	const offered: OwnText[] = [];
	const latest = (await store.list()).slice(0, LOOKED_AT);
	for (const meta of latest) {
		if (offered.length === OFFERED) break;
		if (meta.awaitingText) continue;
		const loaded = await store.load(meta.id);
		const left = meta.progress >= 1 ? 1 : 1 - meta.progress;
		const words = loaded ? Math.round(wordCount(loaded.document) * left) : 0;
		if (words >= minWords)
			offered.push({ id: meta.id, title: meta.title, words });
	}
	return offered;
}
