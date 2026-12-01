import { parseText } from "@speeedy/parsers";
import type { ParseLegacyText } from "./types.ts";

/** 1.x text through the 2.0 plain-text parser: paragraphs, and the language it detects. */
export const parseLegacyText: ParseLegacyText = async (text) => {
	const outcome = await parseText(text);
	if (!outcome.ok) return { ok: false };
	return {
		ok: true,
		document: outcome.document,
		title: outcome.title,
		language: outcome.language.code,
	};
};
