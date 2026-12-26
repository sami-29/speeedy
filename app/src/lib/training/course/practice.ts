import { DOCUMENT_FORMAT_VERSION } from "@speeedy/contracts";
import type { PracticeHandoff } from "#lib/reader/handoff.ts";

export type ReaderPractice = {
	kind: "reader";
	passage: { title: string; text: string };
	prompt: () => string;
};

export function practiceText(
	lesson: number,
	{ title, text }: ReaderPractice["passage"],
	prompt: string,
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
		practice: { lesson, prompt },
	};
}
