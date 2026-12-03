import { describe, expect, it } from "vitest";
import {
	applyCarriedSettings,
	CARRIED_FIELDS,
	carryLegacyProfile,
	NOT_CARRIED_FIELDS,
} from "../src/lib/legacy-import/settings.ts";

const carry = (settings: Record<string, unknown>) =>
	carryLegacyProfile({ settings }).settings;

// Every field of the 1.x `ReaderSettings` (`src/models/types.ts` on `main`).
const ALL_1X_FIELDS = [
	"wpm",
	"fontSize",
	"fontFamily",
	"highlightColor",
	"letterSpacing",
	"focusPosition",
	"pivotOffset",
	"sentencePauseMultiplier",
	"showProgress",
	"focusModeEnabled",
	"theme",
	"chunkSize",
	"bionicMode",
	"smartSpeed",
	"speedRampEnabled",
	"speedRampTarget",
	"dyslexiaMode",
	"peripheralContext",
	"peripheralContextCount",
	"showOrpGuides",
	"hidePunctuationInDisplay",
	"paragraphPauseMultiplier",
	"contextPauseOnClose",
	"colorizeQuotes",
	"colorizeParens",
	"commaAsPause",
	"rewindStep",
	"bionicFocusPosition",
	"countdownEnabled",
	"clickSoundEnabled",
	"clickSoundPitch",
	"ambientNoise",
	"ambientVolume",
	"irlenMode",
	"irlenOpacity",
	"fontWeight",
	"pauseView",
	"quoteHighlightColor",
	"parenHighlightColor",
	"pomodoroReadMinutes",
	"pomodoroBreakMinutes",
	"pomodoroLongBreakMinutes",
	"pomodoroSessionsBeforeLongBreak",
	"removeCitations",
	"tickerMode",
];

// A value for each carried field that no 1.x default and no 2.0 default shares, so setting
// the field alone has to change something.
const CHOSEN: Record<string, unknown> = {
	wpm: 600,
	fontSize: 60,
	fontFamily: "Fira Mono",
	highlightColor: "#112233",
	letterSpacing: 0.1,
	pivotOffset: 10,
	sentencePauseMultiplier: 4,
	showProgress: false,
	focusModeEnabled: true,
	theme: "dark",
	chunkSize: 3,
	bionicMode: true,
	smartSpeed: true,
	speedRampEnabled: true,
	speedRampTarget: 700,
	dyslexiaMode: true,
	peripheralContext: true,
	peripheralContextCount: 2,
	showOrpGuides: false,
	hidePunctuationInDisplay: true,
	paragraphPauseMultiplier: 2.5,
	contextPauseOnClose: false,
	colorizeQuotes: true,
	colorizeParens: true,
	commaAsPause: true,
	rewindStep: 12,
	bionicFocusPosition: "late",
	countdownEnabled: true,
	clickSoundEnabled: false,
	clickSoundPitch: 1.5,
	ambientNoise: "pink",
	ambientVolume: 0.8,
	irlenMode: "mint",
	irlenOpacity: 0.25,
	fontWeight: 700,
	pauseView: "fulltext",
	quoteHighlightColor: "#445566",
	parenHighlightColor: "#778899",
	pomodoroReadMinutes: 40,
	pomodoroBreakMinutes: 10,
	pomodoroLongBreakMinutes: 30,
	pomodoroSessionsBeforeLongBreak: 3,
	removeCitations: true,
};

describe("the parity list", () => {
	it("accounts for every 1.x reader setting, as carried or not carried with a reason", () => {
		const carried = new Set(CARRIED_FIELDS);
		const dropped = new Set(Object.keys(NOT_CARRIED_FIELDS));
		for (const field of ALL_1X_FIELDS) {
			expect(
				carried.has(field) !== dropped.has(field),
				`${field} is in exactly one list`,
			).toBe(true);
		}
		expect(carried.size + dropped.size).toBe(ALL_1X_FIELDS.length);
		for (const reason of Object.values(NOT_CARRIED_FIELDS)) {
			expect(reason.length).toBeGreaterThan(10);
		}
	});

	it("carries nothing for the fields it lists as not carried", () => {
		expect(carry({ tickerMode: true, focusPosition: "left" })).toEqual({
			reader: {},
			audio: {},
		});
	});

	it("carries something for every field it lists as carried", () => {
		for (const field of CARRIED_FIELDS) {
			expect(CHOSEN, `a value for ${field}`).toHaveProperty(field);
			// An overlay strength only means something beside an overlay.
			const alone = carry({
				[field]: CHOSEN[field],
				...(field === "irlenOpacity" ? { irlenMode: "mint" } : {}),
			});
			const count =
				Object.keys(alone.reader).length +
				Object.keys(alone.audio).length +
				(alone.focusOnPlay === undefined ? 0 : 1) +
				(alone.appearance === undefined ? 0 : 1);
			expect(count, `${field} reaches a 2.0 setting`).toBeGreaterThan(0);
		}
	});
});

describe("settings carried over, by group", () => {
	it("core: speed and words per flash, held to the 2.0 ranges", () => {
		expect(carry({ wpm: 450, chunkSize: 3 }).reader).toEqual({
			wpm: 450,
			chunkSize: 3,
		});
		// 1.x allowed 50; 2.0's lowest is 100.
		expect(carry({ wpm: 50, chunkSize: 9 }).reader).toEqual({
			wpm: 100,
			chunkSize: 5,
		});
	});

	it("pacing", () => {
		expect(
			carry({
				smartSpeed: true,
				sentencePauseMultiplier: 4,
				paragraphPauseMultiplier: 2.5,
				commaAsPause: true,
				contextPauseOnClose: false,
				speedRampEnabled: true,
				speedRampTarget: 700,
				rewindStep: 12,
				countdownEnabled: true,
			}).reader,
		).toEqual({
			smartSpeed: true,
			sentencePause: 4,
			paragraphPause: 2.5,
			commaPause: true,
			asidePause: false,
			speedRamp: true,
			rampTarget: 700,
			rewindStep: 12,
			countdown: true,
		});
	});

	it("display: the face, weight, spacing, pivot colour and guides", () => {
		expect(
			carry({
				fontFamily: "Fira Mono",
				dyslexiaMode: true,
				fontWeight: 700,
				letterSpacing: 0.05,
				highlightColor: "#112233",
				showOrpGuides: false,
				hidePunctuationInDisplay: true,
			}).reader,
		).toEqual({
			fontFamily: "fira-mono",
			dyslexiaFont: true,
			fontWeight: 700,
			letterSpacing: 0.05,
			orpColour: "#112233",
			orpGuides: false,
			hidePunctuation: true,
		});
		for (const [name, id] of [
			["JetBrains Mono", "jetbrains-mono"],
			["Source Code Pro", "source-code-pro"],
			["Inconsolata", "inconsolata"],
			["IBM Plex Mono", "ibm-plex-mono"],
		] as const) {
			expect(carry({ fontFamily: name }).reader).toEqual({ fontFamily: id });
		}
		expect(carry({ fontFamily: "Comic Sans" }).reader).toEqual({});
	});

	it("display: a size is a share of the 1.x default of 80 px, and the defaults are left alone", () => {
		expect(carry({ fontSize: 40 }).reader).toEqual({ textSize: 50 });
		expect(carry({ fontSize: 120 }).reader).toEqual({ textSize: 150 });
		// 80 (desktop) and 48 (phone) are the 1.x defaults: the reader never chose them.
		expect(carry({ fontSize: 80 }).reader).toEqual({});
		expect(carry({ fontSize: 48 }).reader).toEqual({});
	});

	it("display: the pivot offset moves from half the width to the whole width, and defaults are left alone", () => {
		expect(carry({ pivotOffset: 10 }).reader).toEqual({ pivotOffset: 5 });
		expect(carry({ pivotOffset: -10 }).reader).toEqual({});
		expect(carry({ pivotOffset: -20 }).reader).toEqual({});
		expect(carry({ highlightColor: "#e63946" }).reader).toEqual({});
	});

	it("words: bionic, focus position, peripheral context and the colours", () => {
		expect(
			carry({
				bionicMode: true,
				bionicFocusPosition: "late",
				peripheralContext: true,
				peripheralContextCount: 2,
				colorizeQuotes: true,
				quoteHighlightColor: "#445566",
				colorizeParens: true,
				parenHighlightColor: "#778899",
			}).reader,
		).toEqual({
			bionic: true,
			focusPosition: "late",
			peripheral: true,
			peripheralCount: 2,
			colourQuotes: true,
			quoteColour: "#445566",
			colourAsides: true,
			asideColour: "#778899",
		});
		// The 1.x default colours are not a choice: 2.0 keeps the theme's.
		expect(
			carry({
				quoteHighlightColor: "#a8dadc",
				parenHighlightColor: "#457b9d",
			}).reader,
		).toEqual({});
	});

	it("paused view and reading features", () => {
		expect(
			carry({
				pauseView: "fulltext",
				showProgress: false,
				removeCitations: true,
			}).reader,
		).toEqual({
			pauseView: "fulltext",
			showProgress: false,
			removeCitations: true,
		});
		expect(carry({ pauseView: "sideways" }).reader).toEqual({});
	});

	it("audio: click, pitch, ambient noise and its volume", () => {
		expect(
			carry({
				clickSoundEnabled: true,
				clickSoundPitch: 1.5,
				ambientNoise: "pink",
				ambientVolume: 0.8,
			}).audio,
		).toEqual({
			tick: true,
			interfaceSounds: true,
			tickPitch: 1.5,
			beds: ["pink"],
			ambientVolume: 0.8,
		});
		expect(carry({ ambientNoise: "none" }).audio).toEqual({ beds: [] });
		// 1.x had one switch for its clicks and its tick.
		expect(carry({ clickSoundEnabled: false }).audio).toEqual({
			tick: false,
			interfaceSounds: false,
		});
		expect(carry({ ambientNoise: "static" }).audio).toEqual({});
	});

	it("comfort: Irlen becomes a tint, and its opacity a share of the strongest", () => {
		expect(carry({ irlenMode: "mint", irlenOpacity: 0.25 }).reader).toEqual({
			tint: "mint",
			tintIntensity: 50,
		});
		// 0.5 is the 1.x strongest.
		expect(carry({ irlenMode: "peach", irlenOpacity: 0.5 }).reader).toEqual({
			tint: "peach",
			tintIntensity: 100,
		});
		// With no overlay there is no strength to set.
		expect(carry({ irlenMode: "none", irlenOpacity: 0.3 }).reader).toEqual({});
	});

	it("pomodoro: the four lengths, with the timer left off", () => {
		expect(
			carry({
				pomodoroReadMinutes: 40,
				pomodoroBreakMinutes: 10,
				pomodoroLongBreakMinutes: 30,
				pomodoroSessionsBeforeLongBreak: 3,
			}).reader,
		).toEqual({
			pomodoroFocusMinutes: 40,
			pomodoroBreakMinutes: 10,
			pomodoroLongBreakMinutes: 30,
			pomodoroRounds: 3,
		});
	});

	it("focus and theme: the 1.x focus mode is focus on Play, its theme the appearance", () => {
		const settings = carry({ focusModeEnabled: true, theme: "dark" });
		expect(settings.focusOnPlay).toBe(true);
		expect(settings.appearance).toBe("dark");
		expect(carry({ theme: "light" }).appearance).toBe("light");
		expect(carry({ theme: "system" }).appearance).toBe("system");
		expect(carry({ theme: "sepia" }).appearance).toBeUndefined();
		expect(carry({ focusModeEnabled: false }).focusOnPlay).toBe(false);
	});

	it("ignores a value of the wrong type and a profile that is not a record", () => {
		expect(carry({ wpm: "fast", smartSpeed: "yes", chunkSize: null })).toEqual({
			reader: {},
			audio: {},
		});
		for (const profile of [null, undefined, 4, "x", [], { settings: 7 }]) {
			expect(carryLegacyProfile(profile)).toEqual({
				settings: { reader: {}, audio: {} },
				dailyGoalMinutes: undefined,
			});
		}
	});
});

describe("the Daily Goal", () => {
	const goal = (goals: unknown) =>
		carryLegacyProfile({ goals, settings: {} }).dailyGoalMinutes;

	it("carries a goal set in minutes", () => {
		expect(goal({ type: "minutes", target: 15 })).toBe(15);
		expect(goal({ type: "minutes", target: 12.6 })).toBe(13);
	});

	it("drops a goal in words: the 2.0 goal is minutes", () => {
		expect(goal({ type: "words", target: 10000 })).toBeUndefined();
	});

	it("drops a goal that is not a usable number of minutes", () => {
		expect(goal({ type: "minutes", target: 0 })).toBeUndefined();
		expect(goal({ type: "minutes", target: 2000 })).toBeUndefined();
		expect(goal({ type: "minutes", target: "15" })).toBeUndefined();
		expect(goal(null)).toBeUndefined();
	});
});

describe("applying carried settings to this device", () => {
	const memory = (initial: Record<string, string> = {}) => {
		const map = new Map(Object.entries(initial));
		return {
			map,
			getItem: (key: string) => map.get(key) ?? null,
			setItem: (key: string, value: string) => void map.set(key, value),
		};
	};
	const json = (storage: ReturnType<typeof memory>, key: string) =>
		JSON.parse(storage.map.get(key) ?? "null");

	it("writes each group under the key 2.0 reads it from", () => {
		const storage = memory();
		const wrote = applyCarriedSettings(
			{
				reader: { wpm: 450, chunkSize: 3 },
				audio: {
					tick: true,
					interfaceSounds: false,
					tickPitch: 1.5,
					beds: ["pink"],
					ambientVolume: 0.8,
				},
				focusOnPlay: true,
				appearance: "dark",
			},
			storage,
		);
		expect(wrote).toBe(true);
		expect(json(storage, "speeedy.reader")).toEqual({ wpm: 450, chunkSize: 3 });
		expect(json(storage, "speeedy.audio")).toEqual({
			volumes: { ambient: 0.8 },
			beds: ["pink"],
			tick: true,
			interfaceSounds: false,
			tickPitch: 1.5,
		});
		expect(json(storage, "speeedy.focus")).toEqual({ onPlay: true });
		expect(storage.map.get("speeedy.appearance")).toBe("dark");
	});

	it("leaves a bed chosen in 2.0 alone, however it was saved", () => {
		for (const chosen of [{ beds: ["rain"] }, { ambient: "white" }]) {
			const storage = memory({ "speeedy.audio": JSON.stringify(chosen) });
			applyCarriedSettings({ reader: {}, audio: { beds: ["brown"] } }, storage);
			expect(json(storage, "speeedy.audio")).toEqual(chosen);
		}
	});

	it("keeps what the reader already chose in 2.0", () => {
		const storage = memory({
			"speeedy.reader": JSON.stringify({ wpm: 300 }),
			"speeedy.audio": JSON.stringify({ tick: false }),
			"speeedy.focus": JSON.stringify({ onPlay: false }),
			"speeedy.appearance": "light",
		});
		applyCarriedSettings(
			{
				reader: { wpm: 450, chunkSize: 3 },
				audio: { tick: true, beds: ["brown"] },
				focusOnPlay: true,
				appearance: "dark",
			},
			storage,
		);
		expect(json(storage, "speeedy.reader")).toEqual({ wpm: 300, chunkSize: 3 });
		expect(json(storage, "speeedy.audio")).toEqual({
			tick: false,
			beds: ["brown"],
		});
		expect(json(storage, "speeedy.focus")).toEqual({ onPlay: false });
		expect(storage.map.get("speeedy.appearance")).toBe("light");
	});

	it("writes nothing when there is nothing to carry or no storage", () => {
		const storage = memory();
		expect(applyCarriedSettings({ reader: {}, audio: {} }, storage)).toBe(
			false,
		);
		expect(storage.map.size).toBe(0);
		expect(
			applyCarriedSettings({ reader: { wpm: 400 }, audio: {} }, undefined),
		).toBe(false);
	});
});

describe("the 1.x name and photo", () => {
	const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ";
	const identity = (profile: Record<string, unknown>) =>
		carryLegacyProfile({ settings: {}, ...profile }).settings.identity;

	it("carries the name and the photo", () => {
		expect(
			identity({
				displayName: "  Rowan Hale ",
				avatarEmoji: "\u{1F98A}",
				avatarImage: PHOTO,
			}),
		).toEqual({ name: "Rowan Hale", photo: PHOTO });
	});

	it("never carries the emoji avatar, and leaves 1.x's default name behind", () => {
		expect(identity({ displayName: "Reader", avatarEmoji: "\u{1F98A}" })).toBe(
			undefined,
		);
		expect(identity({ avatarEmoji: "\u{1F98A}", avatarImage: null })).toBe(
			undefined,
		);
	});

	it("carries only an image as the photo, and a name of a sensible length", () => {
		expect(identity({ avatarImage: "javascript:alert(1)" })).toBeUndefined();
		expect(
			identity({ avatarImage: "data:text/html;base64,PGI+" }),
		).toBeUndefined();
		expect(identity({ displayName: 42 })).toBeUndefined();
		expect(identity({ displayName: "x".repeat(80) })?.name).toHaveLength(40);
	});

	describe("on this device", () => {
		const memory = (initial: Record<string, string> = {}) => {
			const map = new Map(Object.entries(initial));
			return {
				map,
				getItem: (key: string) => map.get(key) ?? null,
				setItem: (key: string, value: string) => void map.set(key, value),
			};
		};

		it("goes where the profile reads it", () => {
			const storage = memory();
			expect(
				applyCarriedSettings(
					{ reader: {}, audio: {}, identity: { name: "Rowan", photo: PHOTO } },
					storage,
				),
			).toBe(true);
			expect(JSON.parse(storage.map.get("speeedy.profile") ?? "null")).toEqual({
				name: "Rowan",
				photo: PHOTO,
			});
		});

		it("keeps a name or photo the reader already set in 2.0", () => {
			const storage = memory({
				"speeedy.profile": JSON.stringify({
					name: "Ro",
					showAchievements: false,
				}),
			});
			applyCarriedSettings(
				{ reader: {}, audio: {}, identity: { name: "Rowan", photo: PHOTO } },
				storage,
			);
			expect(JSON.parse(storage.map.get("speeedy.profile") ?? "null")).toEqual({
				name: "Ro",
				showAchievements: false,
				photo: PHOTO,
			});
		});
	});
});
