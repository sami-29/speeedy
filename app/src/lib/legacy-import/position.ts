import { blockText, type Document, type Position } from "@speeedy/contracts";
import { progressTracker } from "../library/progress.ts";

export type ConvertedPosition = {
	position: Position;
	/** The share of the text before `position`, 0 to 1. */
	progress: number;
	/** What the Position came from: the words skipped, the stored percent, or nothing read. */
	basis: "words" | "percent" | "start";
};

/** How far, in points of percent, the words may land from the stored percent. */
const MAX_POINTS_OFF = 5;

type Word = { block: number; start: number };

const START: ConvertedPosition = {
	position: { block: 0, offset: 0 },
	progress: 0,
	basis: "start",
};

/** Every whitespace-separated word of the text, in reading order. 1.x counted words this way. */
function wordsOf(document: Document): Word[] {
	const words: Word[] = [];
	document.blocks.forEach((block, index) => {
		for (const match of blockText(block).matchAll(/\S+/gu)) {
			words.push({ block: index, start: match.index ?? 0 });
		}
	});
	return words;
}

function segmenter(language: string): Intl.Segmenter {
	try {
		return new Intl.Segmenter(language, { granularity: "sentence" });
	} catch {
		return new Intl.Segmenter("en", { granularity: "sentence" });
	}
}

/** The offset where the sentence holding `offset` starts, inside its block. */
function sentenceStart(
	text: string,
	offset: number,
	split: Intl.Segmenter,
): number {
	let start = 0;
	for (const segment of split.segment(text)) {
		if (segment.index > offset) break;
		start = segment.index;
	}
	return start;
}

const count = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? Math.floor(value)
		: undefined;

/**
 * A 1.x resume point as a Position. 1.x kept a word index into its own tokens and a rounded
 * percent. Skip the index in whitespace-separated words of the text and snap back to the
 * start of that sentence; if the result sits more than 5 points from the stored percent
 * (0 to 100, of the same word count), take the word at the percent instead, snapped the same
 * way. 1.x's two percent denominators, engine tokens and counted words, differ by a few
 * words at most, which is far inside the limit. Anything unreadable is the start.
 */
export function convertPosition(
	document: Document,
	language: string,
	resumeWordIndex: unknown,
	completionPercent: unknown,
): ConvertedPosition {
	const words = wordsOf(document);
	if (words.length === 0) return START;
	const resume = count(resumeWordIndex);
	const percent =
		typeof completionPercent === "number" && Number.isFinite(completionPercent)
			? Math.min(Math.max(completionPercent, 0), 100)
			: undefined;
	if (!resume && !percent) return START;

	const split = segmenter(language === "und" ? "en" : language);
	const total = words.length;
	/** The Position at the sentence start of word `index`, and the words before it. */
	const land = (index: number) => {
		const word = words[Math.min(Math.max(index, 0), total - 1)] as Word;
		const block = document.blocks[word.block];
		const offset = sentenceStart(
			block ? blockText(block) : "",
			word.start,
			split,
		);
		const before = words.filter(
			(each) =>
				each.block < word.block ||
				(each.block === word.block && each.start < offset),
		).length;
		return { position: { block: word.block, offset }, before };
	};
	const result = (
		landing: { position: Position },
		basis: "words" | "percent",
	): ConvertedPosition => ({
		position: landing.position,
		progress: progressTracker(document)(landing.position),
		basis,
	});

	if (resume) {
		const landing = land(resume);
		const off =
			percent === undefined
				? 0
				: Math.abs((landing.before / total) * 100 - percent);
		if (off <= MAX_POINTS_OFF) return result(landing, "words");
	}
	const landing = land(Math.floor(((percent ?? 0) / 100) * total));
	if (landing.position.block === 0 && landing.position.offset === 0) {
		return START;
	}
	return result(landing, "percent");
}
