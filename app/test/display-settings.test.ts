import { buildTimeline } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_DISPLAY_SETTINGS,
	DISPLAY_SETTING_IDS,
	type DisplaySettings,
	textStyle,
} from "../src/lib/reader/display/settings.ts";
import {
	loadReaderSettings,
	READER_PREFS_KEY,
	saveReaderSettings,
} from "../src/lib/reader/prefs.ts";
import {
	DEFAULT_READER_SETTINGS,
	enginePatch,
	engineSettings,
} from "../src/lib/reader/settings.ts";
import { memoryStorage as memory } from "./fake-audio.ts";

/** Every Display and Words setting away from its default. */
const ALL_ON: DisplaySettings = {
	fontFamily: "fira-mono",
	dyslexiaFont: true,
	textSize: 150,
	fontWeight: 300,
	letterSpacing: 0.2,
	pivotOffset: -12,
	orpMark: false,
	orpColour: "#0055aa",
	orpGuides: false,
	hidePunctuation: true,
	bionic: true,
	focusPosition: "late",
	fadeWords: false,
	peripheral: true,
	peripheralCount: 3,
	colourQuotes: true,
	quoteColour: "#116611",
	colourAsides: true,
	asideColour: "#661166",
};

const doc = {
	version: 1 as const,
	blocks: [
		{
			kind: "paragraph" as const,
			text: 'He said "stop," (twice) and left. Then nothing happened, for a while.',
			spans: [],
		},
		{ kind: "paragraph" as const, text: "A second paragraph.", spans: [] },
	],
};

describe("display settings never change the Timeline", () => {
	it("send nothing to the Engine, one at a time or all together", () => {
		const settings = { ...DEFAULT_READER_SETTINGS, ...ALL_ON };
		for (const id of DISPLAY_SETTING_IDS) {
			expect(enginePatch({ [id]: ALL_ON[id] }, settings), id).toEqual({});
		}
		expect(enginePatch(ALL_ON, settings)).toEqual({});
	});

	it("build the same Timeline with ORP marking, Bionic and the dyslexia font on or off", () => {
		const plain = DEFAULT_READER_SETTINGS;
		for (const change of [
			{ orpMark: false },
			{ bionic: true },
			{ dyslexiaFont: true },
			ALL_ON,
		]) {
			expect(
				buildTimeline(doc, engineSettings({ ...plain, ...change })),
			).toEqual(buildTimeline(doc, engineSettings(plain)));
		}
	});
});

describe("display settings on this device", () => {
	it("are listed with every default", () => {
		expect([...DISPLAY_SETTING_IDS].sort()).toEqual(Object.keys(ALL_ON).sort());
		expect(DEFAULT_READER_SETTINGS).toMatchObject(DEFAULT_DISPLAY_SETTINGS);
	});

	it("draw 1.x's guide ticks by default, and leave its words around off", () => {
		expect(DEFAULT_DISPLAY_SETTINGS.orpGuides).toBe(true);
		expect(DEFAULT_DISPLAY_SETTINGS.peripheral).toBe(false);
		expect(DEFAULT_DISPLAY_SETTINGS.fadeWords).toBe(true);
	});

	it("come back as they were saved", () => {
		const storage = memory();
		const saved = { ...DEFAULT_READER_SETTINGS, ...ALL_ON };
		saveReaderSettings(storage, saved);
		expect(loadReaderSettings(storage)).toEqual(saved);
	});

	it("keep each number in its range and drop what is not sound", () => {
		const storage = memory();
		storage.data.set(
			READER_PREFS_KEY,
			JSON.stringify({
				textSize: 900,
				fontWeight: 40,
				letterSpacing: 3,
				pivotOffset: -80,
				peripheralCount: 9,
				fontFamily: "Comic Sans",
				focusPosition: "middle",
				orpColour: "red; background: url(x)",
				quoteColour: 7,
				asideColour: "#ABCDEF",
				bionic: "yes",
			}),
		);
		expect(loadReaderSettings(storage)).toEqual({
			...DEFAULT_READER_SETTINGS,
			textSize: 250,
			fontWeight: 300,
			letterSpacing: 0.5,
			pivotOffset: -30,
			peripheralCount: 3,
			asideColour: "#abcdef",
		});
	});
});

describe("textStyle", () => {
	const style = (change: Partial<DisplaySettings> = {}) =>
		textStyle({ ...DEFAULT_DISPLAY_SETTINGS, ...change });

	it("leaves the theme's face and spacing alone by default", () => {
		expect(style()).toEqual({
			"--aid-size": "1",
			"--aid-weight": "600",
			"--aid-spacing": "0em",
		});
	});

	it("names the chosen face, with a monospace fallback, set as wide as Classic's", () => {
		expect(style({ fontFamily: "ibm-plex-mono" })).toMatchObject({
			"--aid-font": '"IBM Plex Mono", ui-monospace, monospace',
			"--word-scale": "0.86",
		});
	});

	it("scales the text and spaces the letters", () => {
		expect(style({ textSize: 150, letterSpacing: 0.12 })).toMatchObject({
			"--aid-size": "1.5",
			"--aid-spacing": "0.12em",
		});
	});

	it("gives the dyslexia font over the chosen face, with 1.x's wider spacing", () => {
		expect(
			style({ dyslexiaFont: true, fontFamily: "fira-mono" }),
		).toMatchObject({
			"--aid-font": '"OpenDyslexic", ui-sans-serif, system-ui, sans-serif',
			"--aid-spacing": "0.08em",
			"--aid-word-spacing": "0.2em",
			"--aid-line-height": "1.5",
		});
		expect(style({ dyslexiaFont: true, letterSpacing: 0.1 })).toMatchObject({
			"--aid-spacing": "0.18em",
		});
	});
});
