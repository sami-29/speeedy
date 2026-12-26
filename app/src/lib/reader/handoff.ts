import type { Document } from "@speeedy/contracts";
import type { Sample } from "#lib/library/samples.ts";
import type { DocumentSource } from "#lib/library/store.ts";
import type { ReaderPreset } from "./settings.ts";
import type { UrlHints } from "./url-hints.ts";

/** A Lesson lends the reader a Document for one visit, without a Library entry or Position. */
export type PracticeHandoff = {
	source: DocumentSource;
	document: Document;
	title: string;
	language: string;
	practice: { lesson: number; prompt: string };
};

/**
 * What one route leaves for /reader: pasted or shared text, a file, or a document that ships
 * with the app, and where it came from. A Share Link sets `source: "share"` (the reader marks
 * it and waits for Play); the front door's paste or drop sets `source: "own"`. A search page
 * may also ask for a preset: the ADHD page opens the reader at a steady 220 WPM.
 */
export type Handoff =
	| PracticeHandoff
	| ({
			source: DocumentSource;
			preset?: ReaderPreset;
			/** Visit-only URL hints carried from a Share Link's query. */
			hints?: UrlHints;
	  } & ({ text: string } | { file: File } | { sample: Sample }));

// Held in memory only, for one client-side navigation into /reader. It is never written to
// history state or the URL. Only ordinary hand-offs become Library documents.
let pending: Handoff | undefined;

/** Leaves something for /reader to open next. Navigate to /reader right after. */
export function handOff(handoff: Handoff): void {
	pending = handoff;
}

/** Takes the waiting hand-off, if any. A second call returns nothing. */
export function takeHandoff(): Handoff | undefined {
	const handoff = pending;
	pending = undefined;
	return handoff;
}

// The way back: why /reader sent the reader to the Library, in memory the same way.
let notice: string | undefined;

/** Leaves a line for the Library to show. Navigate to /library right after. */
export function leaveNotice(message: string): void {
	notice = message;
}

/** Takes the waiting line, if any. A second call returns nothing. */
export function takeNotice(): string | undefined {
	const message = notice;
	notice = undefined;
	return message;
}
