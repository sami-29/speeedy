import { readJson, writeJson } from "../device-storage.ts";
import { quizLanguage } from "./passage-text.ts";

/**
 * Whether the reader has said yes to sending the text they just read to the AI service. One
 * yes covers every AI feature, on this device only: it is never synced and never sent.
 */
export const AI_CONSENT_KEY = "speeedy.ai.consent";
/** Whether "Hide AI features" is on: every AI control is left out. */
export const AI_HIDDEN_KEY = "speeedy.ai.hidden";

/** True only for a saved yes. Anything missing, damaged or out of reach is no. */
export function loadAiConsent(
	storage: Pick<Storage, "getItem"> | undefined,
): boolean {
	return readJson(storage, AI_CONSENT_KEY) === true;
}

export function saveAiConsent(
	storage: Pick<Storage, "setItem"> | undefined,
	allowed: boolean,
): void {
	writeJson(storage, AI_CONSENT_KEY, allowed);
}

export function loadAiHidden(
	storage: Pick<Storage, "getItem"> | undefined,
): boolean {
	return readJson(storage, AI_HIDDEN_KEY) === true;
}

/**
 * Keep the choice. Hiding AI features withdraws the permission too, so that showing them
 * again asks again.
 */
export function saveAiHidden(
	storage: Pick<Storage, "setItem"> | undefined,
	hidden: boolean,
): void {
	writeJson(storage, AI_HIDDEN_KEY, hidden);
	if (hidden) saveAiConsent(storage, false);
}

/** Whether the Quiz me choice is shown: a language AI supports, and AI not hidden. */
export function quizOffered(language: string, hidden: boolean): boolean {
	return !hidden && quizLanguage(language) !== undefined;
}
