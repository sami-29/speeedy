import { SYNCED_SETTINGS } from "@speeedy/sync";
import { describe, expect, it } from "vitest";
import { BED_IDS } from "../src/lib/audio/beds.ts";
import {
	AUDIO_PREFS_KEY,
	clampPitch,
	clampVolume,
	DEFAULT_AUDIO_PREFS,
	loadAudioPrefs,
	saveAudioPrefs,
} from "../src/lib/audio/prefs.ts";
import { memoryStorage } from "./fake-audio.ts";

describe("audio preferences", () => {
	it("start with the sounds on, Speeedy's Set, every bed off and a quiet bed volume", () => {
		expect(loadAudioPrefs(memoryStorage())).toEqual(DEFAULT_AUDIO_PREFS);
		expect(DEFAULT_AUDIO_PREFS.beds).toEqual([]);
		expect(DEFAULT_AUDIO_PREFS.tick).toBe(true);
		expect(DEFAULT_AUDIO_PREFS.interfaceSounds).toBe(true);
		expect(DEFAULT_AUDIO_PREFS.soundSet).toBe("speeedy");
		expect(DEFAULT_AUDIO_PREFS.muted).toBe(false);
		expect(DEFAULT_AUDIO_PREFS.volumes.cue).toBe(0.5);
		expect(DEFAULT_AUDIO_PREFS.volumes.voice).toBe(1);
		expect(DEFAULT_AUDIO_PREFS.volumes.ambient).toBeLessThan(0.5);
	});

	it("come back as they were saved", () => {
		const storage = memoryStorage();
		const prefs = {
			volumes: { voice: 0.7, ambient: 0.2, cue: 0.9 },
			beds: ["pink" as const, "rain" as const],
			tick: false,
			tickPitch: 1.7,
			interfaceSounds: false,
			soundSet: "glass" as const,
			muted: true,
			unlockChime: "bell" as const,
			sweepTick: true,
			chimeOnUnlock: false,
		};
		saveAudioPrefs(storage, prefs);
		expect(loadAudioPrefs(storage)).toEqual(prefs);
	});

	it("keep only ids, numbers and switches: no text", () => {
		const storage = memoryStorage();
		saveAudioPrefs(storage, DEFAULT_AUDIO_PREFS);
		const saved = JSON.parse(storage.data.get(AUDIO_PREFS_KEY) ?? "{}");
		expect(Object.keys(saved).sort()).toEqual([
			"beds",
			"chimeOnUnlock",
			"interfaceSounds",
			"muted",
			"soundSet",
			"sweepTick",
			"tick",
			"tickPitch",
			"unlockChime",
			"volumes",
		]);
	});

	it("fall back to the defaults for anything missing, damaged or out of range", () => {
		expect(loadAudioPrefs(undefined)).toEqual(DEFAULT_AUDIO_PREFS);
		expect(
			loadAudioPrefs(memoryStorage({ [AUDIO_PREFS_KEY]: "{oops" })),
		).toEqual(DEFAULT_AUDIO_PREFS);
		expect(loadAudioPrefs(memoryStorage({ [AUDIO_PREFS_KEY]: "[]" }))).toEqual(
			DEFAULT_AUDIO_PREFS,
		);
		const odd = memoryStorage({
			[AUDIO_PREFS_KEY]: JSON.stringify({
				volumes: { voice: 4, ambient: "loud", cue: -1 },
				beds: "rain",
				ambient: "blue",
				tick: "yes",
				tickPitch: "high",
				interfaceSounds: "no",
				soundSet: "kazoo",
				muted: "yes",
				unlockChime: "gong",
				sweepTick: "loud",
				chimeOnUnlock: 0,
			}),
		});
		expect(loadAudioPrefs(odd)).toEqual({
			volumes: {
				voice: 1,
				ambient: DEFAULT_AUDIO_PREFS.volumes.ambient,
				cue: 0,
			},
			beds: [],
			tick: true,
			tickPitch: 1,
			interfaceSounds: true,
			soundSet: "speeedy",
			muted: false,
			unlockChime: "fifth",
			sweepTick: false,
			chimeOnUnlock: true,
		});
	});

	it("keep the tick's pitch between 0.1 and 3 times its note, to a tenth", () => {
		const pitch = (tickPitch: unknown) =>
			loadAudioPrefs(
				memoryStorage({ [AUDIO_PREFS_KEY]: JSON.stringify({ tickPitch }) }),
			).tickPitch;
		expect(DEFAULT_AUDIO_PREFS.tickPitch).toBe(1);
		expect(pitch(1.46)).toBe(1.5);
		expect(pitch(0)).toBe(0.1);
		expect(pitch(9)).toBe(3);
		expect(clampPitch(Number.NaN)).toBe(1);
	});

	it("survive a store that throws", () => {
		const blocked = {
			getItem: () => {
				throw new Error("blocked");
			},
			setItem: () => {
				throw new Error("blocked");
			},
		};
		expect(loadAudioPrefs(blocked)).toEqual(DEFAULT_AUDIO_PREFS);
		expect(() => saveAudioPrefs(blocked, DEFAULT_AUDIO_PREFS)).not.toThrow();
	});

	const beds = (saved: object) =>
		loadAudioPrefs(memoryStorage({ [AUDIO_PREFS_KEY]: JSON.stringify(saved) }))
			.beds;

	it("offer six beds: three noise colours and three recordings", () => {
		expect([...BED_IDS]).toEqual([
			"white",
			"pink",
			"brown",
			"rain",
			"cafe",
			"fire",
		]);
	});

	it("keep any layering of the beds, each once, in their own order", () => {
		expect(beds({ beds: ["fire", "white", "kazoo", 3, "white"] })).toEqual([
			"white",
			"fire",
		]);
		expect(beds({ beds: [...BED_IDS] })).toEqual([...BED_IDS]);
	});

	it("carry over the single bed saved before beds could be layered", () => {
		expect(beds({ ambient: "brown" })).toEqual(["brown"]);
		expect(beds({ ambient: "none" })).toEqual([]);
		// Once a list is saved it is the choice, even an empty one.
		expect(beds({ ambient: "pink", beds: [] })).toEqual([]);
	});

	it("clamp a volume to a twentieth between 0 and 1", () => {
		expect(clampVolume(0.52)).toBe(0.5);
		expect(clampVolume(2)).toBe(1);
		expect(clampVolume(-1)).toBe(0);
	});

	it("never go to the server: none of them is a synced setting", () => {
		expect(SYNCED_SETTINGS).not.toContain(AUDIO_PREFS_KEY);
		for (const key of [
			"volumes",
			"ambient",
			"beds",
			"tick",
			"interfaceSounds",
			"soundSet",
			"muted",
			"ambientVolume",
			"voiceVolume",
		]) {
			expect(SYNCED_SETTINGS).not.toContain(key);
		}
	});
});
