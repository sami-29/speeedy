import { isRecord, readJson, writeJson } from "../device-storage.ts";
import type { Opened } from "./view.ts";

/**
 * Who is reading, as this device knows it, and how the achievements show here. Device-only,
 * like the other reading preferences: none of it leaves the device.
 */
export type ProfilePrefs = {
	/** The display name, or empty. */
	name: string;
	/** The photo as a small JPEG data URL, or null for initials. */
	photo: string | null;
	/** "Show achievements": the profile's sections, the Session-end unlock and the dot. */
	showAchievements: boolean;
	/** The last visit to the profile, for what is New. */
	opened: Opened;
};

export const PROFILE_PREFS_KEY = "speeedy.profile";

export const MAX_NAME_LENGTH = 40;
/** A 256 px JPEG is far smaller; this keeps an odd one from filling the storage. */
const MAX_PHOTO_LENGTH = 1_000_000;
const PHOTO = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

export const DEFAULT_PROFILE_PREFS: ProfilePrefs = {
	name: "",
	photo: null,
	showAchievements: true,
	opened: null,
};

/** A name, trimmed and cut to length; empty for anything that is not text. */
export function nameFrom(value: unknown): string {
	if (typeof value !== "string") return "";
	return [...value.trim()].slice(0, MAX_NAME_LENGTH).join("").trim();
}

/** A photo only if it is an image data URL of a sensible size. */
export function photoFrom(value: unknown): string | null {
	return typeof value === "string" &&
		value.length <= MAX_PHOTO_LENGTH &&
		PHOTO.test(value)
		? value
		: null;
}

function openedFrom(value: unknown): Opened {
	if (!isRecord(value) || typeof value.at !== "number") return null;
	const seen = Array.isArray(value.seen)
		? value.seen.filter((id): id is string => typeof id === "string")
		: [];
	return { at: value.at, seen };
}

export function profilePrefsFrom(value: unknown): ProfilePrefs {
	if (!isRecord(value)) return { ...DEFAULT_PROFILE_PREFS };
	return {
		name: nameFrom(value.name),
		photo: photoFrom(value.photo),
		showAchievements:
			typeof value.showAchievements === "boolean"
				? value.showAchievements
				: DEFAULT_PROFILE_PREFS.showAchievements,
		opened: openedFrom(value.opened),
	};
}

export function loadProfilePrefs(
	storage: Pick<Storage, "getItem"> | undefined,
): ProfilePrefs {
	return profilePrefsFrom(readJson(storage, PROFILE_PREFS_KEY));
}

/** Keep the profile. A blocked or full store is not an error: it lasts for the visit. */
export function saveProfilePrefs(
	storage: Pick<Storage, "setItem"> | undefined,
	prefs: ProfilePrefs,
): void {
	writeJson(storage, PROFILE_PREFS_KEY, prefs);
}
