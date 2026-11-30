// The text words the voice server times are the Reading Engine's words. This writes what the
// engine's tokenizer says about the test corpus, so the Python port can be held to it.
// Run with: node voice-server/scripts/engine-words.ts
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tokenize } from "../../packages/engine/src/tokenizer.ts";

const fixtures = join(
	dirname(fileURLToPath(import.meta.url)),
	"../test/fixtures",
);

/** Shapes the corpus does not reach: punctuation placement, astral characters, odd spacing. */
const EXTRA = [
	"",
	"—",
	"...",
	"  leading and trailing  ",
	"two\n\nlines\tand a tab",
	'("really")?(yes)',
	"end.Start",
	"a - b -- c — d",
	"smile 😀 then 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 text",
	"snake_case and __dunder__ names",
	"3.14.15 and 1,5 or 10'000",
	"[1] See p. 4-5, §2.",
	"¿Qué? «Oui», „so“ ‹ja›",
	"rock'n'roll y’all o'clock",
	"C++ and C# at 20°C",
	"# Heading *bold* ~tilde~ `code`",
];

export function engineWords() {
	const corpus: string[] = JSON.parse(
		readFileSync(join(fixtures, "corpus.json"), "utf8"),
	);
	return [...corpus, ...EXTRA].map((text) => ({
		text,
		words: tokenize(text, "en").map(({ text, start, end }) => [
			text,
			start,
			end,
		]),
	}));
}

export const render = () => `${JSON.stringify(engineWords(), null, "\t")}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url))
	writeFileSync(join(fixtures, "engine-words.json"), render());
