import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO_PREFS } from "../src/lib/audio/prefs.ts";
import {
	BUILTIN_PRESETS,
	type Preset,
	presetChanges,
	STEADY_PRESET,
} from "../src/lib/reader/presets.ts";
import {
	DEFAULT_READER_SETTINGS,
	enginePatch,
} from "../src/lib/reader/settings.ts";

const sound = { ...DEFAULT_AUDIO_PREFS, tick: false, beds: ["brown" as const] };

const full: Preset = {
	name: "Everything",
	settings: {
		...DEFAULT_READER_SETTINGS,
		wpm: 500,
		smartSpeed: true,
		punctuationPauses: false,
		fontFamily: "jetbrains-mono",
		tint: "peach",
	},
	sound,
	mode: "pacer",
};

describe("preset group scoping", () => {
	it("applies every group when a preset has none (presets saved before groups)", () => {
		const changes = presetChanges(full);
		expect(changes.settings).toEqual(full.settings);
		expect(changes.sound).toEqual(sound);
		expect(changes.mode).toBe("pacer");
	});

	it("applies every group when all four are chosen", () => {
		const changes = presetChanges({
			...full,
			groups: ["pacing", "display", "sound", "mode"],
		});
		expect(changes).toEqual({
			settings: full.settings,
			sound,
			mode: "pacer",
		});
	});

	it("leaves display, WPM, sound and Reading Mode untouched when scoped to pacing", () => {
		const changes = presetChanges({ ...full, groups: ["pacing"] });
		expect(changes.sound).toBeUndefined();
		expect(changes.mode).toBeUndefined();
		expect(changes.settings).toMatchObject({
			smartSpeed: true,
			punctuationPauses: false,
		});
		for (const key of [
			"wpm",
			"chunkSize",
			"fontFamily",
			"tint",
			"showProgress",
			"pauseView",
		]) {
			expect(changes.settings).not.toHaveProperty(key);
		}
		const current = {
			...DEFAULT_READER_SETTINGS,
			wpm: 300,
			fontFamily: "fira-mono" as const,
			tint: "peach" as const,
			showProgress: false,
		};
		const next = { ...current, ...changes.settings };
		expect(next).toMatchObject({
			...current,
			smartSpeed: true,
			punctuationPauses: false,
		});
	});

	it("leaves pacing, WPM, sound and Reading Mode untouched when scoped to display", () => {
		const changes = presetChanges({ ...full, groups: ["display"] });
		expect(changes.sound).toBeUndefined();
		expect(changes.mode).toBeUndefined();
		expect(changes.settings).toMatchObject({
			fontFamily: "jetbrains-mono",
			tint: "peach",
		});
		expect(changes.settings).not.toHaveProperty("punctuationPauses");
		expect(changes.settings).not.toHaveProperty("smartSpeed");
		expect(changes.settings).not.toHaveProperty("wpm");
		const next = {
			...DEFAULT_READER_SETTINGS,
			wpm: 300,
			punctuationPauses: true,
			...changes.settings,
		};
		expect(next.wpm).toBe(300);
		expect(next.punctuationPauses).toBe(true);
	});

	it("applies only sound when scoped to sound, and only mode and WPM when scoped to mode", () => {
		const soundOnly = presetChanges({ ...full, groups: ["sound"] });
		expect(soundOnly).toEqual({ settings: {}, sound });

		const modeOnly = presetChanges({ ...full, groups: ["mode"] });
		expect(modeOnly).toEqual({ settings: { wpm: 500 }, mode: "pacer" });
	});
});

describe("the built-in Steady (no pauses) preset", () => {
	it("is a read-only pacing-only preset", () => {
		expect(BUILTIN_PRESETS).toContain(STEADY_PRESET);
		expect(STEADY_PRESET.groups).toEqual(["pacing"]);
		expect(presetChanges(STEADY_PRESET)).toEqual({
			settings: { punctuationPauses: false },
		});
	});

	it("turns every pause rule off without touching the rest of the reader", () => {
		const changes = presetChanges(STEADY_PRESET);
		const current = {
			...DEFAULT_READER_SETTINGS,
			wpm: 420,
			fontFamily: "inconsolata" as const,
			smartSpeed: true,
			punctuationPauses: true,
			sentencePause: 5,
			paragraphPause: 2.5,
			commaPause: true,
			asidePause: true,
		};
		const next = { ...current, ...changes.settings };
		expect(enginePatch(changes.settings, next)).toEqual({
			sentencePauseMultiplier: 0,
			paragraphPauseMultiplier: 1,
			commaAsPause: false,
			contextPauseOnClose: false,
		});
		expect(changes.sound).toBeUndefined();
		expect(changes.mode).toBeUndefined();
		expect(next.wpm).toBe(420);
		expect(next.fontFamily).toBe("inconsolata");
	});
});
