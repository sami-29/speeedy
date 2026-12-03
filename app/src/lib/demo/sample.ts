import type { Document } from "@speeedy/contracts";

// What the public pages' demos play. It is a picture of the reader, not page copy, so it
// makes no claim and nothing on the page depends on it.

const paragraph = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

/** The live word demo's loop. */
export const LOOP_SAMPLE = paragraph(
	"Words appear one at a time. Your eyes stay still, and the words come to you. No clutter, just reading.",
);

/** The words "how it works" lets a visitor pick from. No punctuation: each is one flash. */
export const ORP_WORDS = [
	"Your",
	"eyes",
	"rest",
	"on",
	"one",
	"marked",
	"letter",
] as const;

export const ORP_SAMPLE = paragraph(ORP_WORDS.join(" "));
