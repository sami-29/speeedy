import type { Position } from "@speeedy/contracts";
import {
	AI_LANGUAGES,
	AI_MAX_TEXT_CHARS,
	blockText,
	type Document,
	findQuote,
	normalizeLanguageTag,
} from "@speeedy/contracts";

/** One paragraph of a passage, with where its text starts in the document. */
export type PassageBlock = {
	text: string;
	/** The document's block it is from. */
	block: number;
	/** Where `text` begins inside that block's text. */
	offset: number;
};

/**
 * The text a quiz sends: the paragraphs a blank line apart, and for each the place in the
 * document its words come from, so a proving sentence can be found again.
 */
export type QuizPassage = {
	text: string;
	parts: readonly PassageBlock[];
};

const SEPARATOR = "\n\n";
const SPACE = /\s/u;
const WORDISH = /[\p{L}\p{N}\p{M}]/u;

/**
 * The language a quiz is asked for, as the Worker accepts it, or nothing: the document's tag
 * as the app normalises every language (`en-GB` and `EN` are `en`), when AI supports it.
 */
export function quizLanguage(tag: string): string | undefined {
	const language = normalizeLanguageTag(tag.replaceAll("_", "-"));
	return language !== null &&
		(AI_LANGUAGES as readonly string[]).includes(language)
		? language
		: undefined;
}

/**
 * Where the last `max` characters of `text` begin, moved on to a whole word. A cut in the
 * middle of a word drops the rest of that word, so it never splits a surrogate pair either.
 * `text.length` when nothing is left.
 */
export function wordTailStart(text: string, max: number): number {
	let start = text.length - max;
	if (start <= 0) start = 0;
	else if (!SPACE.test(text.charAt(start - 1))) {
		while (start < text.length && !SPACE.test(text.charAt(start))) start++;
	}
	while (start < text.length && SPACE.test(text.charAt(start))) start++;
	return start;
}

/** The last `max` characters of a paragraph, starting at a whole word. */
function tail(block: PassageBlock, max: number): PassageBlock | undefined {
	const { text } = block;
	const start = wordTailStart(text, max);
	if (start >= text.length) return undefined;
	return {
		text: text.slice(start),
		block: block.block,
		offset: block.offset + start,
	};
}

/**
 * The passage as one request sends it, never longer than the Worker takes. When it is too
 * long the end is kept, as the part just read, dropping whole paragraphs from the front;
 * one paragraph that is too long on its own is cut to its last words.
 */
export function quizPassage(
	blocks: readonly PassageBlock[],
	max: number = AI_MAX_TEXT_CHARS,
): QuizPassage | undefined {
	const usable = blocks.filter((block) => block.text.trim() !== "");
	const parts: PassageBlock[] = [];
	let length = 0;
	for (let i = usable.length - 1; i >= 0; i--) {
		const block = usable[i] as PassageBlock;
		const cost = block.text.length + (parts.length > 0 ? SEPARATOR.length : 0);
		if (length + cost > max) {
			if (parts.length === 0) {
				const cut = tail(block, max);
				if (cut) parts.unshift(cut);
			}
			break;
		}
		parts.unshift({
			text: block.text,
			block: block.block,
			offset: block.offset,
		});
		length += cost;
	}
	if (parts.length === 0) return undefined;
	return { text: parts.map((part) => part.text).join(SEPARATOR), parts };
}

const lastCharacter = (text: string) => Array.from(text.slice(-2)).at(-1) ?? "";
const firstCharacter = (text: string) => Array.from(text.slice(0, 2))[0] ?? "";

/** Where `found` (a slice of `text`) begins, skipping a match inside a longer word. */
function indexOfWhole(text: string, found: string): number {
	const first = text.indexOf(found);
	const wordStart = WORDISH.test(firstCharacter(found));
	const wordEnd = WORDISH.test(lastCharacter(found));
	for (let at = first; at !== -1; at = text.indexOf(found, at + 1)) {
		const before = lastCharacter(text.slice(0, at));
		const after = firstCharacter(text.slice(at + found.length));
		if (wordStart && WORDISH.test(before)) continue;
		if (wordEnd && WORDISH.test(after)) continue;
		return at;
	}
	return first;
}

/**
 * Where a proving sentence begins in the document: the first paragraph of what was sent
 * that holds it word for word, ignoring only spacing and quote style. Nothing when it is
 * not in one paragraph, so the reader is shown the sentence without a link.
 */
export function evidencePosition(
	sent: QuizPassage | undefined,
	evidence: string,
): Position | undefined {
	if (!sent) return undefined;
	for (const part of sent.parts) {
		const found = findQuote(part.text, evidence);
		if (found === null) continue;
		const at = indexOfWhole(part.text, found);
		if (at >= 0) return { block: part.block, offset: part.offset + at };
	}
	return undefined;
}

/**
 * A place a saved quiz kept for a proving sentence, when the document still has that sentence
 * there, word for word (ignoring only spacing and quote style). Nothing when it does not, so
 * the reader is shown the sentence without a link rather than one that leads somewhere else.
 */
export function placeStillHolds(
	doc: Pick<Document, "blocks">,
	at: Position | null | undefined,
	evidence: string,
): Position | undefined {
	if (!at || !Number.isInteger(at.block) || !Number.isInteger(at.offset))
		return undefined;
	if (at.block < 0 || at.offset < 0) return undefined;
	const block = doc.blocks[at.block];
	if (!block || evidence.trim() === "") return undefined;
	const text = blockText(block);
	if (at.offset >= text.length) return undefined;
	// A place inside a word is not where the sentence begins.
	if (
		WORDISH.test(firstCharacter(evidence.trim())) &&
		WORDISH.test(lastCharacter(text.slice(0, at.offset)))
	)
		return undefined;
	const window = text.slice(at.offset, at.offset + evidence.length * 2 + 40);
	const found = findQuote(window, evidence);
	return found !== null && window.startsWith(found) ? at : undefined;
}

/** The first words of a text, to tell one saved quiz from another: one line, cut at a word. */
export function leadOf(text: string, max = 80): string {
	const flat = text.replace(/\s+/g, " ").trim();
	const letters = Array.from(flat);
	if (letters.length <= max) return flat;
	const cut = letters.slice(0, max).join("");
	const space = cut.lastIndexOf(" ");
	return `${(space > max / 4 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
