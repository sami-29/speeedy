import { DOCUMENT_FORMAT_VERSION } from "@speeedy/contracts";
import type { Practice, PracticeHandoff } from "#lib/reader/handoff.ts";
import type { UrlHints } from "#lib/reader/url-hints.ts";

export type ReaderPractice = {
	kind: "reader";
	/** The built-in text, which Lesson 5 uses only when no text of the reader's is long enough. */
	passage: { title: string; text: string };
	prompt: () => string;
	/** Lesson 5: practise on one of the reader's own recent texts, in two parts. */
	own?: {
		second: () => string;
		ownNote: () => string;
		builtInNote: () => string;
	};
	/** Lesson 6: open in Listen when a voice can speak the text, and in the Pacer when none can. */
	voice?: {
		listenNote: () => string;
		pacerNote: () => string;
		pacerPrompt: () => string;
	};
};

export function practiceText(
	lesson: number,
	{ title, text }: ReaderPractice["passage"],
	prompt: string,
	{
		hints,
		...more
	}: { hints?: UrlHints } & Partial<Omit<Practice, "lesson" | "prompt">> = {},
): PracticeHandoff {
	return {
		source: "demo",
		title,
		language: "en",
		document: {
			version: DOCUMENT_FORMAT_VERSION,
			blocks: text.split("\n\n").map((paragraph) => ({
				kind: "paragraph",
				text: paragraph,
				spans: [],
			})),
		},
		practice: { lesson, prompt, ...more },
		...(hints && { hints }),
	};
}
