/**
 * The settings that sync (ticket 49), each with the one kind of value it holds: the reading
 * preferences (speed, words per flash, pacing, the display aids and the rewind step) and the
 * Library line. Every other setting, such as the theme, the text size or the face, stays on
 * the device. The server stores only these keys, and only values of their kind.
 */
export const SETTING_KINDS = {
	libraryLineHidden: "boolean",
	wpm: "number",
	chunkSize: "number",
	smartSpeed: "boolean",
	punctuationPauses: "boolean",
	sentencePause: "number",
	paragraphPause: "number",
	commaPause: "boolean",
	asidePause: "boolean",
	speedRamp: "boolean",
	rampTarget: "number",
	rampLength: "number",
	rewindStep: "number",
	orpMark: "boolean",
	bionic: "boolean",
	dyslexiaFont: "boolean",
} as const satisfies Record<string, "boolean" | "number">;

export type SyncedSetting = keyof typeof SETTING_KINDS;

/** The setting keys that sync. */
export const SYNCED_SETTINGS: readonly string[] = Object.keys(SETTING_KINDS);

/** Larger than any reading setting; the app holds each to its own range when it reads it. */
const MAX_SETTING_NUMBER = 100_000;

/** Whether `value` is one `key` can hold. False for a key that does not sync. */
export function isSettingValue(key: string, value: unknown): boolean {
	if (!Object.hasOwn(SETTING_KINDS, key)) return false;
	const kind = SETTING_KINDS[key as SyncedSetting];
	if (kind === "boolean") return typeof value === "boolean";
	return (
		typeof value === "number" &&
		Number.isFinite(value) &&
		value >= 0 &&
		value <= MAX_SETTING_NUMBER
	);
}
