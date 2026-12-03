import { isRecord, readJson, writeJson } from "../device-storage.ts";
import { BED_IDS, type BedId } from "./beds.ts";
import {
	SOUND_SET_IDS,
	type SoundSetId,
	UNLOCK_CHIME_IDS,
	type UnlockChimeId,
} from "./sets.ts";

/** The three buses every sound goes through. */
export type BusName = "voice" | "ambient" | "cue";

/**
 * What the reader chose for sound on this device: a volume for each bus, the Ambient Beds,
 * the Sound Set, the two sound switches and mute. Ids, numbers and switches, never text.
 * Device-only: none of it is a synced setting, so it never leaves the device.
 */
export type AudioPrefs = {
	/** Each from 0 (silent) to 1 (full). */
	volumes: Record<BusName, number>;
	/** The Ambient Beds that are on, layered, in the order of `BED_IDS`. */
	beds: BedId[];
	/** The Word Tick: a short sound on each word shown, in the modes with no sound of their own. */
	tick: boolean;
	/** The tick's pitch, as a multiple of its note: 0.1 to 3, to a tenth. */
	tickPitch: number;
	/** Interface Sounds: a short sound when a button, link or switch is pressed. */
	interfaceSounds: boolean;
	/** The notes Interface Sounds and the Word Tick are played with. */
	soundSet: SoundSetId;
	/** Silence the cue and ambient buses. A Listen voice plays on. */
	muted: boolean;
	/** The chime an achievement unlocks with. */
	unlockChime: UnlockChimeId;
	/** "Tick the sweep": the unlock's 23 ticks sound too, rising, in the Sound Set. */
	sweepTick: boolean;
	/** "Chime on unlock". It also needs Interface Sounds on and mute off. */
	chimeOnUnlock: boolean;
};

export const AUDIO_PREFS_KEY = "speeedy.audio";

export const DEFAULT_AUDIO_PREFS: AudioPrefs = {
	volumes: { voice: 1, ambient: 0.3, cue: 0.5 },
	beds: [],
	tick: true,
	tickPitch: 1,
	interfaceSounds: true,
	soundSet: "speeedy",
	muted: false,
	unlockChime: "fifth",
	sweepTick: false,
	chimeOnUnlock: true,
};

export const MIN_TICK_PITCH = 0.1;
export const MAX_TICK_PITCH = 3;

/** A pitch in range, to a tenth. Not a number is the tick's own note. */
export function clampPitch(pitch: number): number {
	if (!Number.isFinite(pitch)) return DEFAULT_AUDIO_PREFS.tickPitch;
	return Math.min(
		Math.max(Math.round(pitch * 10) / 10, MIN_TICK_PITCH),
		MAX_TICK_PITCH,
	);
}

/** A volume in range, to a twentieth. Not a number is no change (`fallback`). */
export function clampVolume(volume: number, fallback = 1): number {
	if (!Number.isFinite(volume)) return fallback;
	return Math.min(Math.max(Math.round(volume * 20) / 20, 0), 1);
}

export const BUSES: readonly BusName[] = ["voice", "ambient", "cue"];

const flag = (value: unknown, fallback: boolean): boolean =>
	typeof value === "boolean" ? value : fallback;

/** The beds saved. Before they could be layered one was, as `ambient`: it carries over. */
function bedsFrom(value: Record<string, unknown>): BedId[] {
	const saved: unknown[] = Array.isArray(value.beds)
		? value.beds
		: [value.ambient];
	return BED_IDS.filter((bed) => saved.includes(bed));
}

/** A full set of preferences from anything: what is sound is kept, the rest is the default. */
export function audioPrefsFrom(value: unknown): AudioPrefs {
	if (!isRecord(value)) {
		return {
			...DEFAULT_AUDIO_PREFS,
			volumes: { ...DEFAULT_AUDIO_PREFS.volumes },
			beds: [],
		};
	}
	const saved = isRecord(value.volumes) ? value.volumes : {};
	const volumes = { ...DEFAULT_AUDIO_PREFS.volumes };
	for (const bus of BUSES) {
		const level = saved[bus];
		if (typeof level === "number") {
			volumes[bus] = clampVolume(level, volumes[bus]);
		}
	}
	return {
		volumes,
		beds: bedsFrom(value),
		tick: flag(value.tick, DEFAULT_AUDIO_PREFS.tick),
		tickPitch:
			typeof value.tickPitch === "number"
				? clampPitch(value.tickPitch)
				: DEFAULT_AUDIO_PREFS.tickPitch,
		interfaceSounds: flag(
			value.interfaceSounds,
			DEFAULT_AUDIO_PREFS.interfaceSounds,
		),
		soundSet:
			SOUND_SET_IDS.find((set) => set === value.soundSet) ??
			DEFAULT_AUDIO_PREFS.soundSet,
		muted: flag(value.muted, DEFAULT_AUDIO_PREFS.muted),
		unlockChime:
			UNLOCK_CHIME_IDS.find((chime) => chime === value.unlockChime) ??
			DEFAULT_AUDIO_PREFS.unlockChime,
		sweepTick: flag(value.sweepTick, DEFAULT_AUDIO_PREFS.sweepTick),
		chimeOnUnlock: flag(value.chimeOnUnlock, DEFAULT_AUDIO_PREFS.chimeOnUnlock),
	};
}

/** The saved preferences, or the defaults for anything missing, damaged or out of reach. */
export function loadAudioPrefs(
	storage: Pick<Storage, "getItem"> | undefined,
): AudioPrefs {
	return audioPrefsFrom(readJson(storage, AUDIO_PREFS_KEY));
}

/** Keep the preferences. A blocked or full store is not an error: sound works without it. */
export function saveAudioPrefs(
	storage: Pick<Storage, "setItem"> | undefined,
	prefs: AudioPrefs,
): void {
	writeJson(storage, AUDIO_PREFS_KEY, {
		volumes: prefs.volumes,
		beds: prefs.beds,
		tick: prefs.tick,
		tickPitch: prefs.tickPitch,
		interfaceSounds: prefs.interfaceSounds,
		soundSet: prefs.soundSet,
		muted: prefs.muted,
		unlockChime: prefs.unlockChime,
		sweepTick: prefs.sweepTick,
		chimeOnUnlock: prefs.chimeOnUnlock,
	});
}
