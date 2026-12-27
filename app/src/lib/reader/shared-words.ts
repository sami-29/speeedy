import { stopwords } from "@speeedy/parsers/language";

/** Marks a reader may leave out: accents on Latin, Greek and Cyrillic letters, and the vowel
 * signs of Hebrew and Arabic. Marks that make another word stay, as in Japanese (ビル, ビール),
 * Thai and Hindi. */
const ACCENTS =
	/[\u0300-\u036f\u0591-\u05bd\u05bf-\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed]/g;

/** Characters nobody sees or types: the soft hyphen, zero-width marks and joiners, and the
 * marks that set a direction. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060\ufeff]/g;

export const visible = (text: string) => text.replace(INVISIBLE, "");

type Part = { text: string; shared: boolean };

export function localeFor(language: string) {
	try {
		return new Intl.Locale(language);
	} catch {
		return new Intl.Locale("und");
	}
}

export function comparisonKey(base: string) {
	return (word: string) =>
		visible(word)
			.toLocaleLowerCase(base)
			.normalize("NFD")
			.replace(ACCENTS, "")
			.replace(/[’\u02bc]/g, "'")
			.replaceAll("ß", "ss")
			.replaceAll("ς", "σ");
}

/** English function words and transitions. The detector's own list is short: it only has to
 * tell languages apart. */
const ENGLISH = [
	"a after afterwards again against all also am any around away back because before being between both can did do does down",
	"each either even every few first has here how i if its just last like may me might more most much my myself",
	"neither no nor now off once one only other our out over own should so some somewhere soon still such them then these",
	"those through too under until up us very where while why without your yours yourself",
].join(" ");

export function commonWords(base: string) {
	const key = comparisonKey(base);
	const list = stopwords(base);
	const common = new Set(Array.from(list ?? [], key));
	if (base === "en") {
		for (const word of ENGLISH.split(" ")) common.add(word);
	}
	return { common, list };
}

/** Keep the original spelling and punctuation in each block. Only the comparison keys
 * lose case and accents. Never collect more keys than there are words in the passage. */
export function sharedWords(
	blocks: readonly { text: string }[],
	answer: string,
	language: string,
): Part[][] {
	const locale = localeFor(language);
	const base = locale.language || "en";
	const splitter = new Intl.Segmenter(locale, { granularity: "word" });
	const key = comparisonKey(base);
	const { common, list } = commonWords(base);
	const counts = new Map<string, number>();
	let total = 0;
	const words = blocks.map(({ text }) => {
		const spans = [];
		for (const { segment, index, isWordLike } of splitter.segment(text)) {
			if (!isWordLike) continue;
			const word = key(segment);
			total++;
			counts.set(word, (counts.get(word) ?? 0) + 1);
			spans.push({ word, index, end: index + segment.length });
		}
		return spans;
	});

	// Without a word list, skip short words that recur throughout the passage.
	// Keep numbers and rare one-character words (e.g. 猫).
	const needed = new Set<string>();
	for (const [word, count] of counts) {
		if (!/[\p{L}\p{N}]/u.test(word) || common.has(word)) continue;
		if (
			(!locale.language || !list) &&
			count >= 5 &&
			count >= total * 0.02 &&
			/^\p{L}{1,3}$/u.test(word)
		)
			continue;
		needed.add(word);
	}
	const shared = new Set<string>();
	for (const { segment, isWordLike } of splitter.segment(answer)) {
		if (!needed.size) break;
		if (isWordLike) {
			const word = key(segment);
			if (needed.delete(word)) shared.add(word);
		}
	}

	return blocks.map(({ text }, i) =>
		markedParts(
			text,
			(words[i] ?? []).filter(({ word }) => shared.has(word)),
		),
	);
}

/** Mark only the supplied ranges, leaving the rest of the original intact. */
export function markedParts(
	text: string,
	spans: readonly { index: number; end: number }[],
) {
	const parts: Part[] = [];
	let from = 0;
	for (const { index, end } of spans) {
		if (from < index)
			parts.push({ text: text.slice(from, index), shared: false });
		parts.push({ text: text.slice(index, end), shared: true });
		from = end;
	}
	if (from < text.length) parts.push({ text: text.slice(from), shared: false });
	return parts;
}
