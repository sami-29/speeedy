import type { Timeline } from "@speeedy/engine";

/** Where the reader is in the text, in words, and how long the rest takes at their speed. */
export type Remaining = {
	/** The first word of the Frame on screen, counting from 1. 0 in an empty text. */
	word: number;
	/** Every word of the text. */
	words: number;
	/** The rest of the text from the Frame on screen, in milliseconds. */
	ms: number;
};

/**
 * The paused reader's place, for the bottom bar. The Timeline's times are in the speed it
 * was built at, `timelineWpm`; the reader may have changed speed since, to `wpm`.
 */
export function remaining(
	timeline: Timeline,
	index: number,
	timelineWpm: number,
	wpm: number,
): Remaining {
	const { frames } = timeline;
	if (frames.length === 0) return { word: 0, words: 0, ms: 0 };
	const at = Math.min(Math.max(index, 0), frames.length - 1);
	let before = 0;
	let words = 0;
	for (const [i, frame] of frames.entries()) {
		if (i < at) before += frame.words;
		words += frame.words;
	}
	const start = frames[at]?.startMs ?? 0;
	const ms = ((timeline.totalMs - start) * timelineWpm) / wpm;
	return { word: before + 1, words, ms: Math.max(0, Math.round(ms)) };
}
