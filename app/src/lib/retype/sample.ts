import type { RetypePlace, RetypeTarget } from "./target.ts";

/** The first words of every document a reader without Plus may type. */
export const FREE_SAMPLE_WORDS = 1_000;

/** UTF-16 offset where the free sample ends: the end of the 1,000th word. */
export function sampleEnd(target: RetypeTarget): number {
	if (target.words.length <= FREE_SAMPLE_WORDS) return target.text.length;
	return target.words[FREE_SAMPLE_WORDS - 1]?.end ?? target.text.length;
}

/** Whether the document runs past the free sample. */
export function isSampleLimited(target: RetypeTarget): boolean {
	return target.words.length > FREE_SAMPLE_WORDS;
}

/** Whether a reader without Plus has reached the end of their free sample. */
export function hitFreeSampleLimit(
	target: RetypeTarget,
	cursorOffset: number,
	hasPlus: boolean,
): boolean {
	if (hasPlus || !isSampleLimited(target)) return false;
	return cursorOffset >= sampleEnd(target);
}

export type SampleWindow = {
	/** UTF-16 offset where this reader starts typing. */
	start: number;
	/** UTF-16 offset where this reader must stop. */
	end: number;
	/** End of the free sample (the document's end when it is not limited). */
	sampleEnd: number;
	/** True when the free sample cuts this document short for this reader. */
	limited: boolean;
	/** Words in the free sample (all the document's words when under 1,000). */
	sampleWords: number;
	/**
	 * True when the reader's saved place lies past the sample (Plus ended): it stays
	 * saved while the reader gets the sample again from the start.
	 */
	placePreserved: boolean;
};

function clampOffset(target: RetypeTarget, offset: number): number {
	if (!Number.isFinite(offset)) return 0;
	return Math.max(0, Math.min(target.text.length, Math.floor(offset)));
}

/**
 * The stretch of a document a reader may type right now. Without Plus it is the first
 * 1,000 words; without Plus and with a place past the sample, typing starts at the sample
 * again while the saved place is kept untouched.
 */
export function typingWindow(
	target: RetypeTarget,
	options: { hasPlus: boolean; place?: RetypePlace | null },
): SampleWindow {
	const endOfSample = sampleEnd(target);
	const limitedBySample = isSampleLimited(target);
	const sampleWords = Math.min(target.wordCount, FREE_SAMPLE_WORDS);
	if (options.hasPlus) {
		const start = clampOffset(target, options.place?.offset ?? 0);
		return {
			start,
			end: target.text.length,
			sampleEnd: endOfSample,
			limited: false,
			sampleWords,
			placePreserved: false,
		};
	}
	const saved = options.place?.offset ?? 0;
	const beyond = limitedBySample && saved > endOfSample;
	return {
		start: beyond ? 0 : clampOffset(target, saved),
		end: endOfSample,
		sampleEnd: endOfSample,
		limited: limitedBySample,
		sampleWords,
		placePreserved: beyond,
	};
}

/**
 * Which place to keep after a run. A reader whose Plus ended keeps a place that lies past
 * the sample while they type the sample again; every other run saves its new place.
 */
export function placeAfterRun(
	target: RetypeTarget,
	saved: RetypePlace | null,
	typed: RetypePlace,
	hasPlus: boolean,
): RetypePlace {
	if (
		!hasPlus &&
		isSampleLimited(target) &&
		saved !== null &&
		saved.offset > sampleEnd(target) &&
		typed.offset <= sampleEnd(target)
	)
		return saved;
	return typed;
}
