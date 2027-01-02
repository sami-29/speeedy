import type { Document } from "@speeedy/contracts";
import {
	isCyrillicLetter,
	isGreekLetter,
	isLatinLetter,
	isLetterChar,
} from "./characters.ts";

export type TextScript = "latin" | "greek" | "cyrillic";

/**
 * What a document's letters are: one of the three scripts Retype supports, a mixture of
 * them, `none` when it has no letters, or `unsupported` when any letter is in another
 * script. Decided from the text alone, never from the language tag.
 */
export type RetypeScript = TextScript | "mixed" | "none" | "unsupported";

export const SUPPORTED_SCRIPTS: readonly TextScript[] = [
	"latin",
	"greek",
	"cyrillic",
];

export function detectScript(text: string): RetypeScript {
	const found = new Set<TextScript>();
	for (const char of text) {
		if (!isLetterChar(char)) continue;
		if (isLatinLetter(char)) found.add("latin");
		else if (isGreekLetter(char)) found.add("greek");
		else if (isCyrillicLetter(char)) found.add("cyrillic");
		else return "unsupported";
	}
	if (found.size === 0) return "none";
	if (found.size === 1) return [...found][0] as TextScript;
	return "mixed";
}

/** Whether Retype can type text in this script. */
export function isSupportedScript(script: RetypeScript): boolean {
	return script !== "unsupported" && script !== "none";
}

/** Whether the text is in Latin, Greek or Cyrillic (or a mix of them). */
export function supportsRetype(text: string): boolean {
	return isSupportedScript(detectScript(text));
}

/** Script support for a document's text blocks, ignoring image placeholders. */
export function detectDocumentScript(document: Document): RetypeScript {
	let text = "";
	for (const block of document.blocks) {
		if (block.kind === "image-placeholder") continue;
		text += `${block.text}\n`;
	}
	return detectScript(text);
}
