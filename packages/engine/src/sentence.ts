// No imports, so the Node scripts that cut sample audio into sentences can load this file
// directly (`@speeedy/engine/sentence`) and split at the same words Listen's playback does.

/**
 * A sentence-ending mark, possibly followed by closing quotes or brackets: `.` `?"` `!)`. The
 * Devanagari danda and double danda and the Urdu full stop end sentences in Hindi and Urdu.
 */
const SENTENCE_END = /[.!?…。！？؟।॥۔][)\]}"'”’»›]*$/u;

/** Whether a word (as written, with its punctuation) ends a sentence. */
export function isSentenceEnd(word: string): boolean {
	return SENTENCE_END.test(word);
}
