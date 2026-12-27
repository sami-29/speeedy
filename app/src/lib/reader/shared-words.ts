import { stopwords } from "@speeedy/parsers/language";

/** Marks a reader may leave out: accents on Latin, Greek and Cyrillic letters, and the vowel
 * signs of Hebrew and Arabic. Marks that make another word stay, as in Japanese (ビル, ビール),
 * Thai and Hindi. */
const ACCENTS =
	/[\u0300-\u036f\u0591-\u05bd\u05bf-\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed]/g;

type Part = { text: string; shared: boolean };

function localeFor(language: string) {
	try {
		return new Intl.Locale(language);
	} catch {
		return new Intl.Locale("und");
	}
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
	const key = (word: string) =>
		word
			.toLocaleLowerCase(base)
			.normalize("NFD")
			.replace(ACCENTS, "")
			.replaceAll("’", "'")
			.replaceAll("ß", "ss")
			.replaceAll("ς", "σ");
	const list = stopwords(base);
	const common = new Set(Array.from(list ?? [], key));
	if (base === "en") {
		common.add("a");
		common.add("i");
	}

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
		if (!word || common.has(word)) continue;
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

	return blocks.map(({ text }, i) => {
		const parts: Part[] = [];
		let from = 0;
		for (const { word, index, end } of words[i] ?? []) {
			if (!shared.has(word)) continue;
			if (from < index)
				parts.push({ text: text.slice(from, index), shared: false });
			parts.push({ text: text.slice(index, end), shared: true });
			from = end;
		}
		if (from < text.length)
			parts.push({ text: text.slice(from), shared: false });
		return parts;
	});
}
