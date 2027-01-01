import { readJson, writeJson } from "../../device-storage.ts";

/**
 * The browser voices this device has heard end a sentence without reporting a word, by
 * `voiceURI`. Listen shows the full text for them instead of the One-word view. Kept on this
 * device only, never synced: a voice's name means nothing on another device.
 */
export const SENTENCE_ONLY_KEY = "speeedy.listen.sentence-only";

/** Enough for every voice a device has; the oldest goes first. */
export const SENTENCE_ONLY_LIMIT = 40;

/**
 * Whether a voice can be remembered: a named browser voice. Speeedy's own voices (Server,
 * on-device and sample) always report words, and the browser's default has no name.
 */
const rememberable = (uri: unknown): uri is string =>
	typeof uri === "string" && uri !== "" && !uri.startsWith("speeedy:");

/** The remembered voices, oldest first. Nothing for a missing, damaged or blocked store. */
export function loadSentenceOnly(
	storage: Pick<Storage, "getItem"> | undefined,
): string[] {
	const saved = readJson(storage, SENTENCE_ONLY_KEY);
	if (!Array.isArray(saved)) return [];
	const kept = [...new Set(saved.filter(rememberable))];
	return kept.slice(-SENTENCE_ONLY_LIMIT);
}

/**
 * Remember that the voice `uri` reports sentences only (`reportsWords` false), or forget it
 * once it reports a word (true).
 */
export function rememberSentenceOnly(
	storage: Pick<Storage, "getItem" | "setItem"> | undefined,
	uri: string,
	reportsWords: boolean,
): void {
	if (!rememberable(uri)) return;
	const before = loadSentenceOnly(storage);
	const others = before.filter((known) => known !== uri);
	if (reportsWords && others.length === before.length) return;
	const next = reportsWords ? others : [...others, uri];
	writeJson(storage, SENTENCE_ONLY_KEY, next.slice(-SENTENCE_ONLY_LIMIT));
}
