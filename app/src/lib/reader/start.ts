import { DEMO_SAMPLE, type Sample } from "#lib/library/samples.ts";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { goto } from "$app/navigation";
import { type Handoff, handOff } from "./handoff.ts";
import type { ReaderSource } from "./open.ts";
import type { ReaderPreset } from "./settings.ts";

function send(handoff: Handoff): void {
	handOff(handoff);
	void goto(localizeHref("/reader"));
}

/**
 * Sends what a paste or drop box collected to /reader. It goes through memory, never through
 * the URL, so the text cannot reach a server or a log.
 */
export function startReader(source: ReaderSource, preset?: ReaderPreset): void {
	send(
		source.kind === "text"
			? { text: source.text, source: "own", preset }
			: { file: source.file, source: "own", preset },
	);
}

/** Opens a document that ships with the app, marked as a demo. */
export function startSample(sample: Sample): void {
	send({ sample, source: "demo" });
}

/** "Try the demo": the same document wherever it is pressed. */
export function startDemo(): void {
	startSample(DEMO_SAMPLE);
}
