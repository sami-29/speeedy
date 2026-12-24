/** A command's match against a query: how many tokens matched, and how many letters. */
export type MatchScore = {
	matchCount: number;
	matchStrength: number;
};

export type Searchable = {
	label: string;
	aliases?: readonly string[];
};

const WORD = /[\p{L}\p{N}]+/gu;

/** The lowercased words of a label, alias or query, with punctuation dropped. */
export function splitWords(text: string): string[] {
	return text.toLowerCase().match(WORD) ?? [];
}

/**
 * The query's tokens. A leading `>` (the single-list prefix) is ignored, as punctuation
 * between or around words is.
 */
export function queryTokens(query: string): string[] {
	const trimmed = query.trimStart().replace(/^>+/, "").trim();
	return splitWords(trimmed);
}

/** The best word-prefix match of `tokens` in `words`, or undefined when none match. */
export function scoreWords(
	tokens: readonly string[],
	words: readonly string[],
): MatchScore | undefined {
	if (tokens.length === 0) return { matchCount: 0, matchStrength: 0 };
	let matchCount = 0;
	let matchStrength = 0;
	for (const token of tokens) {
		if (words.some((word) => word.startsWith(token))) {
			matchCount++;
			matchStrength += token.length;
		}
	}
	return matchCount > 0 ? { matchCount, matchStrength } : undefined;
}

/** A command's score: each query token matched to the start of a label or alias word. */
export function scoreCommand(
	command: Searchable,
	query: string,
): MatchScore | undefined {
	const tokens = queryTokens(query);
	if (tokens.length === 0) return { matchCount: 0, matchStrength: 0 };
	const words = [command.label, ...(command.aliases ?? [])].flatMap(splitWords);
	return scoreWords(tokens, words);
}

/**
 * Commands matching the query, in their original order. Each query token must match the
 * start of a word in the command's display or an alias. Only the commands tied for the
 * highest match count and then the highest match strength are kept; with an empty query
 * every command is returned.
 */
export function filterCommands<T extends Searchable>(
	commands: readonly T[],
	query: string,
): T[] {
	const tokens = queryTokens(query);
	if (tokens.length === 0) return [...commands];
	const scored: { command: T; score: MatchScore }[] = [];
	for (const command of commands) {
		const words = [command.label, ...(command.aliases ?? [])].flatMap(
			splitWords,
		);
		const score = scoreWords(tokens, words);
		if (score) scored.push({ command, score });
	}
	if (scored.length === 0) return [];
	const maxCount = Math.max(...scored.map((entry) => entry.score.matchCount));
	const withMost = scored.filter(
		(entry) => entry.score.matchCount === maxCount,
	);
	const maxStrength = Math.max(
		...withMost.map((entry) => entry.score.matchStrength),
	);
	return withMost
		.filter((entry) => entry.score.matchStrength === maxStrength)
		.map((entry) => entry.command);
}
