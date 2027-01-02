/** Character classes shared by Retype's target extraction and matching rules. */

const LETTER = /^\p{L}$/u;
const MARK = /^\p{M}$/u;
const WHITESPACE = /^\s$/u;
const LATIN = /^\p{Script=Latin}$/u;
const GREEK = /^\p{Script=Greek}$/u;
const CYRILLIC = /^\p{Script=Cyrillic}$/u;
const DASH = /^\p{Pd}$/u;
const VARIATION_SELECTOR = /^[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]$/u;

const SINGLE_QUOTES = new Set(["'", "‘", "’", "‚", "‛", "′", "＇"]);
const DOUBLE_QUOTES = new Set(['"', "“", "”", "„", "‟", "″", "＂"]);

export const isWhitespaceChar = (char: string): boolean =>
	WHITESPACE.test(char);

export const isLetterChar = (char: string): boolean => LETTER.test(char);

export const isMarkChar = (char: string): boolean => MARK.test(char);

export const isVariationSelector = (char: string): boolean =>
	VARIATION_SELECTOR.test(char);

export const isLatinLetter = (char: string): boolean => LATIN.test(char);

export const isGreekLetter = (char: string): boolean => GREEK.test(char);

export const isCyrillicLetter = (char: string): boolean => CYRILLIC.test(char);

export const isSupportedLetter = (char: string): boolean =>
	isLatinLetter(char) || isGreekLetter(char) || isCyrillicLetter(char);

export const isDashChar = (char: string): boolean =>
	DASH.test(char) || char === "\u2212";

export const isSingleQuoteChar = (char: string): boolean =>
	SINGLE_QUOTES.has(char);

export const isDoubleQuoteChar = (char: string): boolean =>
	DOUBLE_QUOTES.has(char);

export const isWordLikeChar = (char: string): boolean =>
	/[\p{L}\p{N}\p{M}]/u.test(char);

/**
 * Whether a single character can be typed on a common keyboard, or matched by the rules
 * (curly quotes, dashes, ellipsis). Combining marks are handled separately so that they
 * stay attached to their letter.
 */
export function isTypableCharacter(char: string): boolean {
	if (char === " " || isWhitespaceChar(char)) return true;
	if (char.length === 1) {
		const code = char.charCodeAt(0);
		if (code >= 0x21 && code <= 0x7e) return true;
	}
	return (
		isSupportedLetter(char) ||
		isSingleQuoteChar(char) ||
		isDoubleQuoteChar(char) ||
		isDashChar(char) ||
		char === "…"
	);
}
