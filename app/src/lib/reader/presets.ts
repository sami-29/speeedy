import {
	type AudioPrefs,
	audioPrefsFrom,
	DEFAULT_AUDIO_PREFS,
} from "../audio/prefs.ts";
import { isRecord, readJson, writeJson } from "../device-storage.ts";
import { DEFAULT_MODE_ID, type ModeId } from "./modes.ts";
import { readerSettingsFrom } from "./prefs.ts";
import { DEFAULT_READER_SETTINGS, type ReaderSettings } from "./settings.ts";

/**
 * A setting group a Preset can cover. A Preset with no `groups` covers every group, so one
 * saved before groups existed still applies in full.
 */
export const PRESET_GROUPS = ["pacing", "display", "sound", "mode"] as const;
export type PresetGroup = (typeof PRESET_GROUPS)[number];

/** The group each reader setting belongs to. Sound and Reading Mode are applied apart. */
type SettingGroup = Exclude<PresetGroup, "sound">;
const SETTING_GROUPS = {
	fontFamily: "display",
	dyslexiaFont: "display",
	textSize: "display",
	fontWeight: "display",
	letterSpacing: "display",
	pivotOffset: "display",
	orpMark: "display",
	orpColour: "display",
	orpGuides: "display",
	hidePunctuation: "display",
	bionic: "display",
	focusPosition: "display",
	fadeWords: "display",
	peripheral: "display",
	peripheralCount: "display",
	colourQuotes: "display",
	quoteColour: "display",
	colourAsides: "display",
	asideColour: "display",
	pomodoro: "pacing",
	pomodoroShowTimer: "pacing",
	pomodoroFocusMinutes: "pacing",
	pomodoroBreakMinutes: "pacing",
	pomodoroLongBreakMinutes: "pacing",
	pomodoroRounds: "pacing",
	wpm: "mode",
	chunkSize: "display",
	smartSpeed: "pacing",
	punctuationPauses: "pacing",
	sentencePause: "pacing",
	paragraphPause: "pacing",
	commaPause: "pacing",
	asidePause: "pacing",
	speedRamp: "pacing",
	rampTarget: "pacing",
	rampLength: "pacing",
	rewindStep: "pacing",
	countdown: "pacing",
	backToSentence: "pacing",
	pauseView: "display",
	showProgress: "display",
	showKeytips: "display",
	removeCitations: "display",
	tint: "display",
	tintIntensity: "display",
} satisfies Record<keyof ReaderSettings, SettingGroup>;

/**
 * A reader's own named set of settings: the reader settings, the sound and the Reading Mode.
 * Kept on this device under `speeedy.presets` and never synced. Not to be confused with
 * `READER_PRESETS`, the fixed settings a page opens the reader with.
 */
export type Preset = {
	name: string;
	settings: ReaderSettings;
	sound: AudioPrefs;
	mode: ModeId;
	/** The groups applying the preset overwrites. Absent covers every group. */
	groups?: PresetGroup[];
};

export type PresetSnapshot = Omit<Preset, "name">;

export type BuiltinPresetId = "steady";

/** A built-in Preset the reader cannot change or delete. It carries only what it sets. */
export type BuiltinPreset = {
	id: BuiltinPresetId;
	settings: Partial<ReaderSettings>;
	groups: readonly PresetGroup[];
};

/** Steady (no pauses): every word at the same speed, with only the pacing group touched. */
export const STEADY_PRESET: BuiltinPreset = {
	id: "steady",
	settings: {
		punctuationPauses: false,
		smartSpeed: false,
		speedRamp: false,
	},
	groups: ["pacing"],
};

/** The built-in presets, in the order the reader sees them. */
export const BUILTIN_PRESETS: readonly BuiltinPreset[] = [STEADY_PRESET];

/** What a Preset can carry, whether saved by the reader or built in. */
export type PresetSource = {
	settings: Partial<ReaderSettings>;
	sound?: AudioPrefs;
	mode?: ModeId;
	groups?: readonly PresetGroup[];
};

/** The changes applying a preset makes. A group left out keeps what the reader has. */
export type PresetChanges = {
	settings: Partial<ReaderSettings>;
	sound?: AudioPrefs;
	mode?: ModeId;
};

/** What applying a preset changes: only the groups it covers, and only the keys it carries. */
export function presetChanges(preset: PresetSource): PresetChanges {
	const groups = preset.groups ?? PRESET_GROUPS;
	const settings: Partial<ReaderSettings> = {};
	for (const key of Object.keys(preset.settings) as (keyof ReaderSettings)[]) {
		if (!groups.includes(SETTING_GROUPS[key])) continue;
		const value = preset.settings[key];
		if (value !== undefined) {
			(settings as Record<string, unknown>)[key] = value;
		}
	}
	const changes: PresetChanges = { settings };
	if (groups.includes("sound") && preset.sound !== undefined) {
		changes.sound = preset.sound;
	}
	if (groups.includes("mode") && preset.mode !== undefined) {
		changes.mode = preset.mode;
	}
	return changes;
}

/**
 * A snapshot limited to the chosen groups: settings outside them are the defaults, and sound
 * and Reading Mode are defaults unless their group is chosen, so a partial preset never
 * stores a Visit-only URL hint or a setting it will not apply.
 */
export function scopePresetSnapshot(
	snapshot: PresetSnapshot,
	groups: readonly PresetGroup[],
): PresetSnapshot {
	const settings = { ...DEFAULT_READER_SETTINGS };
	for (const key of Object.keys(SETTING_GROUPS) as (keyof ReaderSettings)[]) {
		if (!groups.includes(SETTING_GROUPS[key])) continue;
		(settings as Record<string, unknown>)[key] = snapshot.settings[key];
	}
	return {
		settings,
		sound: groups.includes("sound") ? snapshot.sound : DEFAULT_AUDIO_PREFS,
		mode: groups.includes("mode") ? snapshot.mode : DEFAULT_MODE_ID,
	};
}

export type PresetResult =
	| { ok: true; presets: Preset[] }
	| { ok: false; reason: "blank" | "taken" | "missing" };

export const PRESETS_KEY = "speeedy.presets";
/** A name longer than this is cut: it has to fit a button. */
export const MAX_PRESET_NAME = 40;

const cleanName = (name: string) => name.trim().slice(0, MAX_PRESET_NAME);
const sameName = (a: string, b: string) =>
	a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/** Save under `name`, over any preset with that name in another case. */
export function savePreset(
	presets: readonly Preset[],
	name: string,
	snapshot: PresetSnapshot,
): PresetResult {
	const clean = cleanName(name);
	if (!clean) return { ok: false, reason: "blank" };
	const preset = { name: clean, ...snapshot };
	const at = presets.findIndex((entry) => sameName(entry.name, clean));
	if (at === -1) return { ok: true, presets: [...presets, preset] };
	return { ok: true, presets: presets.with(at, preset) };
}

/** Give a preset a new name. Another preset's name, or a blank one, is refused. */
export function renamePreset(
	presets: readonly Preset[],
	from: string,
	to: string,
): PresetResult {
	const clean = cleanName(to);
	if (!clean) return { ok: false, reason: "blank" };
	const at = presets.findIndex((entry) => sameName(entry.name, from));
	const found = presets[at];
	if (!found) return { ok: false, reason: "missing" };
	if (
		presets.some((entry, index) => index !== at && sameName(entry.name, clean))
	) {
		return { ok: false, reason: "taken" };
	}
	return { ok: true, presets: presets.with(at, { ...found, name: clean }) };
}

export const deletePreset = (
	presets: readonly Preset[],
	name: string,
): Preset[] => presets.filter((entry) => !sameName(entry.name, name));

/** The stored groups that are real, in the canonical order; none or damaged is every group. */
function presetGroupsFrom(value: unknown): PresetGroup[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const groups = PRESET_GROUPS.filter((group) => value.includes(group));
	return groups.length > 0 ? groups : undefined;
}

/** The saved presets. A damaged one is dropped; a sound one has its settings repaired. */
export function loadPresets(
	storage: Pick<Storage, "getItem"> | undefined,
): Preset[] {
	const saved = readJson(storage, PRESETS_KEY);
	if (!Array.isArray(saved)) return [];
	const presets: Preset[] = [];
	for (const entry of saved) {
		if (!isRecord(entry) || typeof entry.name !== "string") continue;
		const name = cleanName(entry.name);
		if (!name || presets.some((preset) => sameName(preset.name, name)))
			continue;
		const groups = presetGroupsFrom(entry.groups);
		const preset: Preset = {
			name,
			settings: readerSettingsFrom(entry.settings),
			sound: audioPrefsFrom(entry.sound),
			mode: typeof entry.mode === "string" ? entry.mode : DEFAULT_MODE_ID,
		};
		if (groups) preset.groups = groups;
		presets.push(preset);
	}
	return presets;
}

/** Keep the presets. A blocked or full store is not an error: they last for this visit. */
export function savePresets(
	storage: Pick<Storage, "setItem"> | undefined,
	presets: readonly Preset[],
): void {
	writeJson(storage, PRESETS_KEY, presets);
}
