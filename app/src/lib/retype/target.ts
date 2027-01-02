import type { Block, Document } from "@speeedy/contracts";
import {
	isLetterChar,
	isMarkChar,
	isTypableCharacter,
	isVariationSelector,
	isWhitespaceChar,
	isWordLikeChar,
} from "./characters.ts";

/** A text block's place in the extracted target. */
export type RetypeBlock = {
	/** Index of the block in the original Document. */
	block: number;
	/** UTF-16 start in `text`. */
	start: number;
	/** UTF-16 end in `text`. */
	end: number;
};

/** A whitespace-delimited word carrying at least one letter or digit. */
export type RetypeWord = {
	/** UTF-16 start in `text`. */
	start: number;
	/** UTF-16 end in `text`. */
	end: number;
};

/** The typable text of a Document, with its blocks and word boundaries. */
export type RetypeTarget = {
	/** Blocks in order, typable characters only, joined by a line break. */
	text: string;
	blocks: readonly RetypeBlock[];
	words: readonly RetypeWord[];
	wordCount: number;
};

/** Where typing continues: the start of the next word after the last finished one. */
export type RetypePlace = {
	/** UTF-16 offset in the target text. */
	offset: number;
	/** How many whole words lie before `offset`. */
	finishedWords: number;
};

const isNonNegativeInteger = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function isRetypePlace(value: unknown): value is RetypePlace {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return false;
	const keys = Object.keys(value);
	if (
		keys.length !== 2 ||
		!keys.includes("offset") ||
		!keys.includes("finishedWords")
	)
		return false;
	const { offset, finishedWords } = value as Record<string, unknown>;
	return isNonNegativeInteger(offset) && isNonNegativeInteger(finishedWords);
}

/**
 * Cleans one block's text: keeps supported letters, attached combining marks, ASCII
 * keyboard characters, common whitespace and the typographic equivalents Retype matches
 * (curly quotes, dashes, ellipsis). Everything else is skipped, without glueing the words
 * on either side together.
 */
function cleanBlockText(text: string): string {
	const out: string[] = [];
	let pendingSpace = false;
	let skipped = false;

	for (const char of text) {
		if (isWhitespaceChar(char)) {
			pendingSpace = true;
			skipped = false;
			continue;
		}
		if (isMarkChar(char)) {
			const previous = out[out.length - 1];
			if (
				!isVariationSelector(char) &&
				!pendingSpace &&
				!skipped &&
				previous !== undefined &&
				(isLetterChar(previous) || isMarkChar(previous))
			) {
				out.push(char);
			}
			continue;
		}
		if (!isTypableCharacter(char)) {
			if (out.length > 0) skipped = true;
			continue;
		}
		if (pendingSpace) {
			if (out.length > 0) out.push(" ");
			pendingSpace = false;
		} else if (skipped && out.length > 0 && isWordLikeChar(char)) {
			out.push(" ");
		}
		out.push(char);
		skipped = false;
	}
	return out.join("");
}

function targetOf(text: string, blocks: readonly RetypeBlock[]): RetypeTarget {
	const words: RetypeWord[] = [];
	for (const match of text.matchAll(/\S+/gu)) {
		const token = match[0];
		if (!/[\p{L}\p{N}]/u.test(token)) continue;
		const start = match.index ?? 0;
		words.push({ start, end: start + token.length });
	}
	return { text, blocks, words, wordCount: words.length };
}

/** Extracts the typable text of a Document's blocks, in order. */
export function extractTarget(document: Document): RetypeTarget {
	const blocks: RetypeBlock[] = [];
	let text = "";
	document.blocks.forEach((block: Block, index) => {
		if (block.kind === "image-placeholder") return;
		const cleaned = cleanBlockText(block.text);
		if (cleaned === "") return;
		if (text !== "") text += "\n";
		const start = text.length;
		text += cleaned;
		blocks.push({ block: index, start, end: text.length });
	});
	return targetOf(text, blocks);
}

/** A target from a single stretch of text, for tests and simple callers. */
export function targetFromText(text: string): RetypeTarget {
	const cleaned = cleanBlockText(text);
	const blocks =
		cleaned === "" ? [] : [{ block: 0, start: 0, end: cleaned.length }];
	return targetOf(cleaned, blocks);
}

/**
 * The place to save for a target cursor: the start of the next word after the last finished
 * one, never past `limit` (the end of the free sample or the document).
 */
export function placeOf(
	target: RetypeTarget,
	cursor: number,
	limit: number = target.text.length,
): RetypePlace {
	const at = Number.isFinite(cursor)
		? Math.max(0, Math.min(target.text.length, Math.floor(cursor)))
		: 0;
	const cap = Number.isFinite(limit)
		? Math.max(0, Math.min(target.text.length, Math.floor(limit)))
		: target.text.length;
	let low = 0;
	let high = target.words.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		const word = target.words[middle];
		if (word && word.end <= at) low = middle + 1;
		else high = middle;
	}
	const finishedWords = low;
	const nextStart =
		finishedWords === 0
			? 0
			: (target.words[finishedWords]?.start ?? target.text.length);
	return { offset: Math.min(nextStart, cap), finishedWords };
}
