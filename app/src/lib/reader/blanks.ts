import type { Passage } from "./passage.ts";
import { commonWords, comparisonKey, localeFor } from "./shared-words.ts";

/** Yield between small batches so the reader can keep playing while a book is indexed. */
export function* countWords(
	blocks: readonly ({ text: string } | { kind: "image-placeholder" })[],
	language: string,
) {
	const locale = localeFor(language);
	const key = comparisonKey(locale.language || "en");
	const words = new Intl.Segmenter(locale, { granularity: "word" });
	const counts = new Map<string, number>();
	let n = 0;
	for (const block of blocks) {
		if (!("text" in block)) continue;
		const { text } = block;
		for (const { isWordLike, segment } of words.segment(text)) {
			if (++n % 1024 === 0) yield;
			if (!isWordLike) continue;
			const word = key(segment);
			counts.set(word, (counts.get(word) ?? 0) + 1);
		}
	}
	return counts;
}

export type Blank = {
	before: string;
	word: string;
	after: string;
	block: number;
	start: number;
};

// Intl can break after a title or initials, even before the person's name.
const abbreviation =
	/(?:^|\s)(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|(?:\p{L}\.)*\p{L})\.\s*$/iu;

function* sentences(text: string, splitter: Intl.Segmenter) {
	let start = 0;
	for (const { index, segment } of splitter.segment(text)) {
		const end = index + segment.length;
		if (end < text.length && abbreviation.test(segment)) continue;
		yield { text: text.slice(start, end).trimEnd(), start };
		start = end;
	}
}

type Sentence = {
	block: number;
	text: string;
	start: number;
	keys: Set<string>;
};
type Candidate = {
	sentence: Sentence;
	index: number;
	word: string;
	id: string;
	rank: number;
	frequency: number;
};

function compare(a: Candidate, b: Candidate) {
	return (
		b.rank - a.rank ||
		a.frequency - b.frequency ||
		b.word.length - a.word.length
	);
}

/** Only the chosen contexts are visible. A later prompt must neither give away an
 * earlier answer nor ask for a word the reader has already seen. */
export function pickBlanks(
	blocks: readonly Pick<Passage["blocks"][number], "kind" | "text">[],
	counts: ReadonlyMap<string, number>,
	language: string,
	visible: string,
): Blank[] {
	const locale = localeFor(language);
	const base = locale.language || "en";
	const key = comparisonKey(base);
	const { common } = commonWords(base);
	const words = new Intl.Segmenter(locale, { granularity: "word" });
	const splitter = new Intl.Segmenter(locale, { granularity: "sentence" });
	const seen = new Set<string>();
	for (const { segment, isWordLike } of words.segment(visible))
		if (isWordLike) seen.add(key(segment));
	const choices: Candidate[][] = [];
	for (const [block, part] of blocks.entries()) {
		if (
			["heading", "table-text", "code", "image-placeholder"].includes(part.kind)
		)
			continue;
		for (const { text, start } of sentences(part.text, splitter)) {
			const sentence = { block, text, start, keys: new Set<string>() };
			const repeated = new Set<string>();
			const candidates: Candidate[] = [];
			const whole = new Set<string>();
			for (const { segment: word, index, isWordLike } of words.segment(text)) {
				if (!isWordLike) continue;
				const id = key(word);
				whole.add(id);
				// "Marta's" and "O'Connor" show the reader "Marta" and "Connor" too.
				for (const shown of new Set([id, ...id.split("'")])) {
					if (sentence.keys.has(shown)) repeated.add(shown);
					sentence.keys.add(shown);
				}
				if (common.has(id) || seen.has(id) || !/[\p{L}\p{N}]/u.test(id))
					continue;
				const rank = /^\p{N}/u.test(word)
					? 2
					: whole.size > 1 && /^\p{Lu}/u.test(word)
						? 1
						: 0;
				candidates.push({
					sentence,
					index,
					word,
					id,
					rank,
					frequency: counts.get(id) ?? 0,
				});
			}
			if (whole.size < 2) continue;
			const unique = candidates.filter((c) => !repeated.has(c.id));
			if (unique.length) choices.push(unique);
		}
	}

	// Take the best available prompt from each stretch, in reading order.
	const result: Blank[] = [];
	const answers: string[] = [];
	const size = Math.min(5, choices.length);
	for (let i = 0; i < size; i++) {
		const group = choices.slice(
			Math.floor((i * choices.length) / size),
			Math.floor(((i + 1) * choices.length) / size),
		);
		const best = group
			.flat()
			.sort(compare)
			.find(
				({ sentence, id }) =>
					!seen.has(id) && !answers.some((answer) => sentence.keys.has(answer)),
			);
		if (!best) continue;
		const {
			sentence: { block, text, start, keys },
			index,
			word,
			id,
		} = best;
		result.push({
			block,
			start: start + index,
			word,
			before: text.slice(0, index),
			after: text.slice(index + word.length),
		});
		answers.push(id);
		for (const word of keys) seen.add(word);
	}
	return result;
}
