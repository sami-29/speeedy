import {
	isCustomTheme,
	isDeletedTheme,
	isRetypePlaceValue,
	isServerVoiceId,
	RETYPE_PLACE_KEY_PREFIX,
	retypePlaceHashOf,
	THEME_KEY_PREFIX,
	themeIdOf,
} from "@speeedy/contracts";

/**
 * The settings that sync (ticket 49), each with the one kind of value it holds: the reading
 * preferences (speed, words per flash, pacing, the display aids and the rewind step), the
 * Library line, and Listen's Server Voice and voice speed. Every other setting, such as the
 * theme in use, light or dark, the text size, the face or the Device Voice, stays on the
 * device. The server stores only these keys, and only values of their kind. Custom Themes sync
 * too (ticket 98), each under its own key, and each document's typing place (ticket 124) under
 * a key named by its content hash (`isSyncedSetting`).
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
	/** One of `SERVER_VOICE_IDS`: a Device or browser voice is never a value here. */
	serverVoice: "server-voice",
	voiceRate: "number",
} as const satisfies Record<string, "boolean" | "number" | "server-voice">;

export type SyncedSetting = keyof typeof SETTING_KINDS;

/** The fixed setting keys that sync. Custom Themes and typing places add one key each. */
export const SYNCED_SETTINGS: readonly string[] = Object.keys(SETTING_KINDS);

/** Whether `key` syncs: one of `SYNCED_SETTINGS`, a Custom Theme's or a typing place's. */
export const isSyncedSetting = (key: string): boolean =>
	Object.hasOwn(SETTING_KINDS, key) ||
	themeIdOf(key) !== undefined ||
	retypePlaceHashOf(key) !== undefined;

/**
 * The keys one pass syncs: `fixed` (all of `SYNCED_SETTINGS` unless named), every Custom
 * Theme's and every typing place's.
 */
export function syncedKeys(fixed: readonly string[] = SYNCED_SETTINGS): {
	has(key: string): boolean;
} {
	const named = new Set(fixed);
	return {
		has: (key) =>
			named.has(key) ||
			themeIdOf(key) !== undefined ||
			retypePlaceHashOf(key) !== undefined,
	};
}

/**
 * Whether `key` names a Custom Theme, valid or not. Such a key is never just ignored: one with a
 * bad id or value is refused.
 */
export const isThemeSetting = (key: string): boolean =>
	key.startsWith(THEME_KEY_PREFIX);

/** Whether `key` names a typing place, valid or not. Such a key with a bad hash is refused. */
export const isRetypePlaceSetting = (key: string): boolean =>
	key.startsWith(RETYPE_PLACE_KEY_PREFIX);

/**
 * Whether `key` claims to be a setting that syncs, valid or not: such a setting must hold a value
 * of its kind. Any other key is dropped by the merge.
 */
export const claimsSetting = (key: string): boolean =>
	Object.hasOwn(SETTING_KINDS, key) ||
	isThemeSetting(key) ||
	isRetypePlaceSetting(key);

/**
 * The latest time a JavaScript `Date` can hold, so no device's clock, however wrong, gives a
 * later one. Below it every whole number is exact, so a change one later always beats it.
 */
export const MAX_SETTING_TIME = 8.64e15;

/**
 * A setting's change time: a whole number of milliseconds, 0 up to `MAX_SETTING_TIME` (security
 * review of ticket 98, L1).
 */
export const isSettingTime = (value: unknown): value is number =>
	Number.isSafeInteger(value) &&
	(value as number) >= 0 &&
	(value as number) <= MAX_SETTING_TIME;

/** Larger than any reading setting; the app holds each to its own range when it reads it. */
const MAX_SETTING_NUMBER = 100_000;

/** Whether `value` is one `key` can hold. False for a key that does not sync. */
export function isSettingValue(key: string, value: unknown): boolean {
	if (isThemeSetting(key))
		return (
			themeIdOf(key) !== undefined &&
			(isCustomTheme(value) || isDeletedTheme(value))
		);
	if (isRetypePlaceSetting(key))
		return retypePlaceHashOf(key) !== undefined && isRetypePlaceValue(value);
	if (!Object.hasOwn(SETTING_KINDS, key)) return false;
	const kind = SETTING_KINDS[key as SyncedSetting];
	if (kind === "boolean") return typeof value === "boolean";
	if (kind === "server-voice") return isServerVoiceId(value);
	return (
		typeof value === "number" &&
		Number.isFinite(value) &&
		value >= 0 &&
		value <= MAX_SETTING_NUMBER
	);
}
