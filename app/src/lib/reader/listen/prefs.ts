import { baseLanguage } from "@speeedy/contracts";
import { isRecord, readJson, writeJson } from "../../device-storage.ts";

/** How Listen shows the text: running text, or the spoken word alone (the One-word view). */
export type ListenViewChoice = "fulltext" | "word";

/**
 * What Listen remembers on this device: the voice speed, one voice per language, and the
 * view. Only ids and a number, never text. Sync carries the speed and a Server Voice (ticket
 * 49, through `synced-listen.ts`); a Device or browser voice and the view are never sent.
 */
export type ListenPrefs = {
	rate: number;
	/** The voice the reader chose, by `voiceURI`, for each primary language. */
	voices: Record<string, string>;
	/**
	 * When the English voice was last chosen, here or by a synced Server Voice: a Server Voice
	 * chosen on another device replaces it only if chosen later.
	 */
	englishChosenAt?: number;
	/** The view the reader last chose. Not set: full text, as Listen first opens. */
	view?: ListenViewChoice;
};

export const LISTEN_PREFS_KEY = "speeedy.listen";

export const DEFAULT_PREFS: ListenPrefs = { rate: 1, voices: {} };

/** Browser voices take speeds well beyond these; up to 2.5 times keeps them clear. */
export const RATE_MIN = 0.5;
export const RATE_MAX = 2.5;
export const RATE_STEP = 0.1;

/** A speed in range, to a tenth. Not a number is normal speed. */
export function clampRate(rate: number): number {
	if (!Number.isFinite(rate)) return 1;
	const tenths = Math.round(rate * 10) / 10;
	return Math.min(Math.max(tenths, RATE_MIN), RATE_MAX);
}

/** One step faster (`1`) or slower (`-1`). */
export const stepRate = (rate: number, direction: 1 | -1): number =>
	clampRate(rate + direction * RATE_STEP);

export const withRate = (prefs: ListenPrefs, rate: number): ListenPrefs => ({
	...prefs,
	rate: clampRate(rate),
});

export const withView = (
	prefs: ListenPrefs,
	view: ListenViewChoice,
): ListenPrefs => ({ ...prefs, view });

const languageKey = (language: string | undefined): string =>
	baseLanguage(language) ?? "und";

/**
 * The voice for a document's language, or no choice (the browser picks) when `uri` is
 * undefined. `at`: when the reader chose it, kept for English, whose Server Voice syncs.
 */
export function withVoice(
	prefs: ListenPrefs,
	language: string | undefined,
	uri: string | undefined,
	at?: number,
): ListenPrefs {
	const key = languageKey(language);
	const voices = { ...prefs.voices };
	if (uri === undefined) delete voices[key];
	else voices[key] = uri;
	return key === "en" && at !== undefined
		? { ...prefs, voices, englishChosenAt: at }
		: { ...prefs, voices };
}

/** The saved preferences, or the defaults for anything missing, damaged or out of reach. */
export function loadPrefs(
	storage: Pick<Storage, "getItem"> | undefined,
): ListenPrefs {
	const parsed = readJson(storage, LISTEN_PREFS_KEY);
	if (!isRecord(parsed)) return DEFAULT_PREFS;
	const voices: Record<string, string> = {};
	if (isRecord(parsed.voices)) {
		for (const [language, uri] of Object.entries(parsed.voices)) {
			if (typeof uri === "string") voices[language] = uri;
		}
	}
	const chosenAt = parsed.englishChosenAt;
	const view = parsed.view;
	return {
		rate: typeof parsed.rate === "number" ? clampRate(parsed.rate) : 1,
		voices,
		...(typeof chosenAt === "number" && Number.isFinite(chosenAt)
			? { englishChosenAt: chosenAt }
			: {}),
		...(view === "word" || view === "fulltext" ? { view } : {}),
	};
}

/**
 * Keep only what changed from `before` to `after`, over what is stored now, so another tab's
 * speed, voices or view stay. A voice is one language's: the others stay as stored. Nothing
 * changed: nothing is written.
 */
export function saveChangedPrefs(
	storage: Pick<Storage, "getItem" | "setItem"> | undefined,
	before: ListenPrefs,
	after: ListenPrefs,
): void {
	const next: ListenPrefs = { ...loadPrefs(storage) };
	next.voices = { ...next.voices };
	let changed = false;
	if (after.rate !== before.rate) {
		next.rate = after.rate;
		changed = true;
	}
	if (after.view !== before.view && after.view !== undefined) {
		next.view = after.view;
		changed = true;
	}
	if (
		after.englishChosenAt !== before.englishChosenAt &&
		after.englishChosenAt !== undefined
	) {
		next.englishChosenAt = after.englishChosenAt;
		changed = true;
	}
	for (const key of new Set([
		...Object.keys(before.voices),
		...Object.keys(after.voices),
	])) {
		const uri = after.voices[key];
		if (uri === before.voices[key]) continue;
		if (uri === undefined) delete next.voices[key];
		else next.voices[key] = uri;
		changed = true;
	}
	if (changed) savePrefs(storage, next);
}

/** Keep the preferences. A blocked or full store is not an error: Listen works without it. */
export function savePrefs(
	storage: Pick<Storage, "setItem"> | undefined,
	prefs: ListenPrefs,
): void {
	writeJson(storage, LISTEN_PREFS_KEY, {
		rate: prefs.rate,
		voices: prefs.voices,
		...(prefs.englishChosenAt === undefined
			? {}
			: { englishChosenAt: prefs.englishChosenAt }),
		...(prefs.view === undefined ? {} : { view: prefs.view }),
	});
}
