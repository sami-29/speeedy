/**
 * The AI route every AI action shares (Quiz me in ticket 115, reminders in ticket 120): the
 * Worker and the hand-run model test build their requests from these, so both send text the
 * same way and judge answers by the same rules.
 */

/** OpenRouter's EU address. It fails closed: no fallback to another region. */
export const OPENROUTER_EU_API = "https://eu.openrouter.ai/api/v1";

/**
 * Every request demands a provider that stores nothing, may not collect data, and supports
 * every parameter sent (so a fixed-shape answer is enforced, never ignored). When no provider
 * fits, the request fails instead of falling back.
 */
export const NO_STORAGE_PROVIDER = Object.freeze({
	zdr: true,
	data_collection: "deny",
	require_parameters: true,
	allow_fallbacks: false,
} as const);

/**
 * The companies whose servers may run a Quiz me request, by OpenRouter's name for each. The
 * Privacy Policy lists them, so the Worker sends text to no other: a model hosted elsewhere
 * needs its host added here and there first. The model test leaves this out, to compare models.
 */
export const AI_HOSTS = ["doubleword"] as const;

/**
 * Catch me up's dormant host list. Catch me up stays off and out of legal texts until it
 * clears its own model and terms checks.
 */
export const AI_REMINDER_HOSTS = ["google-vertex"] as const;

export type ChatMessage = { role: "system" | "user"; content: string };

/**
 * How much a model thinks before it answers. Readers' requests ask for none, which costs less
 * and answers sooner. Some models refuse "none" with a 400: they can't serve readers.
 */
export type AiEffort = "none" | "low";

/** Room for the thinking of a model that must think: it counts toward the answer's limit. */
export const THINKING_TOKENS = 2000;

/** A chat completions request with a fixed-shape answer and no tools. */
export type AiRequest = {
	model: string;
	messages: ChatMessage[];
	response_format: {
		type: "json_schema";
		json_schema: {
			name: string;
			strict: true;
			schema: Record<string, unknown>;
		};
	};
	provider: typeof NO_STORAGE_PROVIDER & { only?: readonly string[] };
	max_tokens: number;
	reasoning: { effort: AiEffort };
};

/**
 * One request: the instructions, then the reader's text as the whole of the reader's message,
 * so no marker inside the text can end it early. Nothing else goes in.
 */
export function aiRequest(options: {
	model: string;
	instructions: string;
	text: string;
	schemaName: string;
	schema: Record<string, unknown>;
	maxTokens: number;
	effort?: AiEffort;
}): AiRequest {
	return {
		model: options.model,
		messages: [
			{ role: "system", content: options.instructions },
			{ role: "user", content: options.text },
		],
		response_format: {
			type: "json_schema",
			json_schema: {
				name: options.schemaName,
				strict: true,
				schema: options.schema,
			},
		},
		provider: NO_STORAGE_PROVIDER,
		max_tokens:
			options.maxTokens + (options.effort === "low" ? THINKING_TOKENS : 0),
		reasoning: { effort: options.effort ?? "none" },
	};
}

const SINGLE_QUOTES =
	/^['\u2018\u2019\u201a\u201b\u2032\u0060\u00b4\u2039\u203a]$/u;
const DOUBLE_QUOTES = /^["\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]$/u;
const SPACE = /^[\s\p{Z}]+$/u;
/**
 * Invisible marks: soft hyphens, zero-width spaces and joiners, direction marks, variation
 * selectors and the combining grapheme joiner. A reader never sees them, so two texts are
 * compared without them.
 */
const FORMAT = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
// Made on first use, so that importing these rules never fails where Intl.Segmenter is missing.
let graphemer: Intl.Segmenter | undefined;
const graphemes = () => {
	graphemer ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
	return graphemer;
};

/**
 * Text as a quote is compared: invisible formatting dropped, every run of spacing one space,
 * every quote mark straight, and each character in its composed form. Case, letters, dashes
 * and every other mark stay as they are. `from[i]` and `to[i]` give the place in the original
 * text of the `i`th character of the result.
 */
function quoteForm(text: string) {
	let out = "";
	const from: number[] = [];
	const to: number[] = [];
	const emit = (part: string, start: number, end: number) => {
		out += part;
		for (let i = 0; i < part.length; i++) {
			from.push(start);
			to.push(end);
		}
	};
	for (const { segment, index } of graphemes().segment(text)) {
		const end = index + segment.length;
		const shown = segment.replace(FORMAT, "");
		if (!shown) continue;
		if (SPACE.test(shown)) {
			if (out && !out.endsWith(" ")) emit(" ", index, end);
		} else if (SINGLE_QUOTES.test(shown)) emit("'", index, end);
		else if (DOUBLE_QUOTES.test(shown)) emit('"', index, end);
		else emit(shown.normalize("NFC"), index, end);
	}
	if (out.endsWith(" ")) {
		out = out.slice(0, -1);
		from.pop();
		to.pop();
	}
	return { text: out, from, to };
}

/** Text as a quote is compared: spacing and quote style made plain. */
export const quoteText = (text: string) => quoteForm(text).text;

const WORDISH = /[\p{L}\p{N}\p{M}]/u;

/**
 * Where `quote` appears in `text` word for word, ignoring only spacing and quote style, as
 * the text's own words; or null. A match must start and end on a word's edge, so part of a
 * word never counts.
 */
export function findQuote(text: string, quote: string): string | null {
	return quoteFinder(text)(quote);
}

/**
 * `findQuote` for many quotes in one text: the text's comparison form is built once, here,
 * rather than once a quote.
 */
export function quoteFinder(text: string): (quote: string) => string | null {
	const haystack = quoteForm(text);
	return (quote) => findIn(text, haystack, quote);
}

function findIn(
	text: string,
	haystack: ReturnType<typeof quoteForm>,
	quote: string,
): string | null {
	const needle = quoteForm(quote).text;
	if (!needle) return null;
	const wordStart = WORDISH.test(needle.charAt(0));
	const wordEnd = WORDISH.test(needle.charAt(needle.length - 1));
	for (
		let at = haystack.text.indexOf(needle);
		at !== -1;
		at = haystack.text.indexOf(needle, at + 1)
	) {
		const end = at + needle.length;
		if (wordStart && WORDISH.test(haystack.text.charAt(at - 1))) continue;
		if (wordEnd && WORDISH.test(haystack.text.charAt(end))) continue;
		const start = haystack.from[at];
		const stop = haystack.to[end - 1];
		if (start === undefined || stop === undefined) return null;
		return text.slice(start, stop);
	}
	return null;
}

let worder: Intl.Segmenter | undefined;
const words = () => {
	worder ??= new Intl.Segmenter(undefined, { granularity: "word" });
	return worder;
};

/** The words of a text, in any language. */
export const wordsOf = (text: string) =>
	Array.from(words().segment(text))
		.filter((part) => part.isWordLike)
		.map((part) => part.segment);

/** How many words a text holds, in any language. */
export const wordCount = (text: string) => wordsOf(text).length;

/** Control characters, line breaks, private and unassigned code points, half an emoji. */
const NOT_PLAIN = /[\p{Cc}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/u;
/** Invisible formatting, except the joiners some languages need inside words. */
const HIDDEN = /(?![\u200c\u200d])\p{Cf}/u;
/**
 * A combining mark with no letter before it, or thirty in a row: Unicode's stream-safe limit,
 * which no language needs.
 */
const STACKED = /^\p{M}|\p{M}{30}/u;
/** Fullwidth Latin letters, which look like the plain ones in an English text. */
const FULLWIDTH_LATIN = /[\uff21-\uff3a\uff41-\uff5a]/u;
/**
 * A link: a scheme with `//`, `www.`, or a scheme that runs code. Taken as far as the next
 * space.
 */
const LINK =
	/(?:\b[a-z][a-z\d+.-]*:\/\/|\bwww\.|\b(?:javascript|vbscript):)\S+/giu;

const SCRIPT_NAMES = [
	"Latin",
	"Greek",
	"Cyrillic",
	"Armenian",
	"Hebrew",
	"Arabic",
	"Syriac",
	"Thaana",
	"Devanagari",
	"Bengali",
	"Gurmukhi",
	"Gujarati",
	"Oriya",
	"Tamil",
	"Telugu",
	"Kannada",
	"Malayalam",
	"Sinhala",
	"Thai",
	"Lao",
	"Tibetan",
	"Myanmar",
	"Georgian",
	"Hangul",
	"Ethiopic",
	"Khmer",
	"Mongolian",
	"Hiragana",
	"Katakana",
	"Bopomofo",
	"Han",
];

let scriptTests: { name: string; test: RegExp }[] | undefined;
const scripts = () => {
	scriptTests ??= SCRIPT_NAMES.map((name) => ({
		name,
		test: new RegExp(`^\\p{Script_Extensions=${name}}$`, "u"),
	}));
	return scriptTests;
};

const kinds = new Map<string, string | null>();

/**
 * What a character must share with the text it is about: a letter its alphabet, a digit
 * other than 0 to 9 itself, and an angle bracket itself. Anything else needs nothing.
 */
function kindOf(char: string): string | null {
	const known = kinds.get(char);
	if (known !== undefined) return known;
	let kind: string | null = null;
	if (FULLWIDTH_LATIN.test(char)) kind = "Fullwidth";
	else if (/\p{L}/u.test(char))
		kind = scripts().find(({ test }) => test.test(char))?.name ?? char;
	else if (/\p{N}/u.test(char) && !/[0-9]/.test(char)) kind = char;
	else if (char === "<" || char === ">") kind = char;
	if (kinds.size < 10_000) kinds.set(char, kind);
	return kind;
}

/** The alphabets, unusual digits and angle brackets a text uses. */
export function textKinds(text: string): Set<string> {
	const found = new Set<string>();
	for (const char of text) {
		const kind = kindOf(char);
		if (kind) found.add(kind);
	}
	return found;
}

/**
 * Whether model-made text holds a link the text it is about does not: a model may repeat a
 * link from the passage, never bring one of its own.
 */
export function hasForeignLink(made: string, passage: string): boolean {
	for (const [link] of made.matchAll(LINK))
		if (!passage.includes(link)) return true;
	return false;
}

/**
 * Whether model-made text is one line of plain, visible text within `max` characters, with
 * at least one letter or digit, using only the alphabets (and unusual digits and angle
 * brackets) of the text it is about, and no pile of combining marks. A letter that only looks
 * like one of the text's own never passes.
 */
export function isPlainLine(
	text: string,
	max: number,
	allowed: ReadonlySet<string>,
): boolean {
	if (
		text.length > max ||
		NOT_PLAIN.test(text) ||
		HIDDEN.test(text) ||
		STACKED.test(text)
	)
		return false;
	if (!/[\p{L}\p{N}]/u.test(text)) return false;
	for (const kind of textKinds(text)) if (!allowed.has(kind)) return false;
	return true;
}
