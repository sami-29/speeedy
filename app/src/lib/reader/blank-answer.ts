import { comparisonKey, localeFor, visible } from "./shared-words.ts";

const letter = (text: string) => /^\p{L}/u.test(text);

/** Only a letter may change. Skip the first difference, then the tails must match. */
export function acceptsAnswer(
	printed: string,
	answer: string,
	language: string,
): boolean {
	const word = visible(printed);
	const guess = visible(answer).trim();
	if (!guess) return false;
	const locale = localeFor(language);
	const key = comparisonKey(locale.language || "en");
	// Separators and leading zeroes are part of a number. Never parse or round it.
	if (/^\p{N}/u.test(word)) return word === guess;
	if (key(word) === key(guess)) return true;
	if (/\p{N}/u.test(word)) return false;

	// Split before folding case: even a letter that expands (ß → ss) counts once.
	const splitter = new Intl.Segmenter(locale, { granularity: "grapheme" });
	const expected = Array.from(splitter.segment(word), ({ segment }) =>
		key(segment),
	);
	if (expected.filter(letter).length < 5) return false;
	const typed: string[] = [];
	for (const { segment } of splitter.segment(guess)) {
		if (typed.length > expected.length) return false;
		typed.push(key(segment));
	}
	if (expected.length - typed.length > 1) return false;
	let i = 0;
	while (i < expected.length && expected[i] === typed[i]) i++;
	const dropExpected = expected.length >= typed.length;
	const dropTyped = typed.length >= expected.length;
	if (dropExpected && !letter(expected[i] ?? "")) return false;
	if (dropTyped && !letter(typed[i] ?? "")) return false;
	return expected
		.slice(i + Number(dropExpected))
		.every((part, j) => part === typed[i + Number(dropTyped) + j]);
}
