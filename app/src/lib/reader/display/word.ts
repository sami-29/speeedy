import { computeOrp, type Frame } from "@speeedy/engine";
import type { DisplaySettings } from "./settings.ts";

/** A stretch of a flash, bold or not. */
export type Segment = { text: string; strong: boolean };

/** A flash as drawn: what sits left of the pivot letter, the letter, and what follows. */
export type FlashParts = {
	before: Segment[];
	pivot: Segment[];
	after: Segment[];
};

/** 1.x's list of closing marks, with their typographic and non-Latin forms. */
const TRAILING = /[.,;:!?'")\]}…。！？؟，；：、”’»›]+$/u;
const LETTER = /[\p{L}\p{N}]/u;
const MARK = /\p{M}/u;
/** The share of a word's letters that Bionic bolds, as in 1.x. */
const BIONIC_SHARE = 0.4;

/** A word without its closing punctuation. A word that is only punctuation is kept. */
const trimmed = (word: string): string => word.replace(TRAILING, "") || word;

const wordsOf = (text: string, hidePunctuation: boolean): string[] => {
	const words = text.split(" ");
	return hidePunctuation ? words.map(trimmed) : words;
};

/**
 * How much of a word Bionic bolds, as a UTF-16 length: up to the end of the last letter in
 * the first four tenths, with its combining marks. A word with no letters has no bold.
 */
function boldLength(word: string): number {
	const chars = Array.from(word);
	const letters = chars.filter((char) => LETTER.test(char)).length;
	if (letters === 0) return 0;
	let left = Math.max(1, Math.ceil(letters * BIONIC_SHARE));
	let length = 0;
	let i = 0;
	for (; i < chars.length && left > 0; i++) {
		const char = chars[i] as string;
		length += char.length;
		if (LETTER.test(char)) left--;
	}
	for (; i < chars.length && MARK.test(chars[i] as string); i++) {
		length += (chars[i] as string).length;
	}
	return length;
}

/** The stretches of `text` that are bold, as [from, to) pairs. */
function boldRanges(words: readonly string[]): [number, number][] {
	const ranges: [number, number][] = [];
	let at = 0;
	for (const word of words) {
		const length = boldLength(word);
		if (length > 0) ranges.push([at, at + length]);
		at += word.length + 1;
	}
	return ranges;
}

/** `text` from `from` to `to`, cut where the weight changes. */
function segments(
	text: string,
	from: number,
	to: number,
	bold: readonly [number, number][],
): Segment[] {
	const cuts = [from, to];
	for (const range of bold) {
		for (const edge of range) {
			if (edge > from && edge < to) cuts.push(edge);
		}
	}
	cuts.sort((a, b) => a - b);
	const out: Segment[] = [];
	for (let i = 0; i < cuts.length - 1; i++) {
		const start = cuts[i] as number;
		const end = cuts[i + 1] as number;
		if (end <= start) continue;
		out.push({
			text: text.slice(start, end),
			strong: bold.some(([a, b]) => start >= a && start < b),
		});
	}
	return out;
}

/** What to draw for a Frame. The Frame is only read: its text and timing stay as they are. */
export function flashParts(
	frame: Pick<Frame, "text">,
	settings: Pick<
		DisplaySettings,
		"bionic" | "focusPosition" | "hidePunctuation"
	>,
): FlashParts {
	const words = wordsOf(frame.text, settings.hidePunctuation);
	const text = words.join(" ");
	// The pivot is taken from the first word, as the Engine takes it.
	const orp = computeOrp(words[0] ?? "", settings.focusPosition);
	const start = orp.before.length;
	const end = start + orp.pivot.length;
	const bold = settings.bionic ? boldRanges(words) : [];
	return {
		before: segments(text, 0, start, bold),
		pivot: segments(text, start, end, bold),
		after: segments(text, end, text.length, bold),
	};
}

/** A quote or a bracket opening a word somewhere in a flash. */
const OPENS_QUOTE = /(?:^|[\s([{])["“„«‹‘']/u;
const OPENS_ASIDE = /[([]/u;

/**
 * The colour a flash takes for being quoted or an aside. Quotes win where both apply, as in
 * 1.x. The Frame's context is its first word's, so a flash of several words is also read
 * for a quote or bracket that opens inside it.
 */
export function flashTint(
	frame: Pick<Frame, "text" | "words" | "context">,
	settings: Pick<DisplaySettings, "colourQuotes" | "colourAsides">,
): "quote" | "aside" | null {
	const { context } = frame;
	const several = frame.words > 1;
	if (
		settings.colourQuotes &&
		(context.inQuotes || (several && OPENS_QUOTE.test(frame.text)))
	)
		return "quote";
	if (
		settings.colourAsides &&
		(context.inParens ||
			context.inBrackets ||
			(several && OPENS_ASIDE.test(frame.text)))
	)
		return "aside";
	return null;
}

/** Up to `count` words on each side of the Frame at `index`, in reading order. */
export function peripheralWords(
	frames: readonly Pick<Frame, "text">[],
	index: number,
	count: number,
	hidePunctuation: boolean,
): { before: string; after: string } {
	const before: string[] = [];
	for (let i = index - 1; i >= 0 && before.length < count; i--) {
		before.unshift(...wordsOf(frames[i]?.text ?? "", hidePunctuation));
	}
	const after: string[] = [];
	for (let i = index + 1; i < frames.length && after.length < count; i++) {
		after.push(...wordsOf(frames[i]?.text ?? "", hidePunctuation));
	}
	return {
		before: before.slice(-count).join(" "),
		after: after.slice(0, count).join(" "),
	};
}

/** A stretch of text, and whether it is symbols that fill their cell (see `symbolRuns`). */
export type SymbolRun = { text: string; symbol: boolean };

/** Blocks and shades, solid shapes, and anything drawn as a colour emoji. */
const SYMBOL_CHAR =
	/[\u2580-\u25FF\p{Emoji_Presentation}\p{Regional_Indicator}]|\u20E3|\p{Extended_Pictographic}\uFE0F/u;
// Made on first use: a browser without Intl.Segmenter must still open the reader.
let graphemes: Intl.Segmenter | undefined;

/**
 * Split text into runs of letters and runs of symbols that fill their whole cell: block
 * characters and colour emoji light up far more of a word's box than letters do, so while
 * words are held they are set smaller. Each emoji stays whole. Text with none of them, as
 * nearly all text is, comes back as one run without being split.
 */
export function symbolRuns(text: string): SymbolRun[] {
	if (!text) return [];
	if (!SYMBOL_CHAR.test(text)) return [{ text, symbol: false }];
	// Without the splitter the whole text is set smaller, which is the safe side.
	if (typeof Intl.Segmenter !== "function") return [{ text, symbol: true }];
	graphemes ??= new Intl.Segmenter("und", { granularity: "grapheme" });
	const runs: SymbolRun[] = [];
	for (const { segment } of graphemes.segment(text)) {
		const symbol = SYMBOL_CHAR.test(segment);
		const last = runs.at(-1);
		if (last?.symbol === symbol) last.text += segment;
		else runs.push({ text: segment, symbol });
	}
	return runs;
}
