import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO_PREFS } from "../src/lib/audio/prefs.ts";
import { buildCommands } from "../src/lib/command/commands.ts";
import { filterCommands } from "../src/lib/command/filter.ts";
import { STEADY_PRESET } from "../src/lib/reader/presets.ts";
import { DEFAULT_READER_SETTINGS } from "../src/lib/reader/settings.ts";

const base = {
	family: "speeedy" as const,
	appearance: "light" as const,
	soundSet: DEFAULT_AUDIO_PREFS.soundSet,
	beds: [],
	muted: false,
	tick: true,
	presets: [
		{
			name: "Night",
			settings: { ...DEFAULT_READER_SETTINGS, wpm: 320 },
			sound: DEFAULT_AUDIO_PREFS,
			mode: "pacer",
		},
	],
	documents: [{ id: "doc-1", title: "The Long Article" }],
	settings: DEFAULT_READER_SETTINGS,
};

const ids = (commands: ReturnType<typeof buildCommands>) =>
	commands.map((command) => command.id);

describe("global commands", () => {
	it("exposes themes, appearance, sound sets, beds, presets, documents and routes", () => {
		const commands = buildCommands(base);
		const commandIds = ids(commands);
		for (const id of [
			"theme-speeedy",
			"theme-editorial",
			"theme-cozy",
			"appearance-light",
			"appearance-dark",
			"sound-set-speeedy",
			"sound-set-glass",
			"bed-rain",
			"preset-steady",
			"preset-saved-Night",
			"document-doc-1",
			"route-library",
			"route-reader",
			"route-stats",
			"route-training",
			"route-training-course",
			"route-account",
			"route-changelog",
		]) {
			expect(commandIds).toContain(id);
		}
	});

	it("opens the Course without listing individual Lessons", () => {
		const course = buildCommands(base).filter((command) =>
			command.id.startsWith("route-training-course"),
		);
		expect(course.map((command) => command.action)).toEqual([
			{ kind: "route", path: "/training/course" },
		]);
	});

	it("keeps the built-in Steady preset and the saved presets applying through preset actions", () => {
		const commands = buildCommands(base);
		const steady = commands.find((command) => command.id === "preset-steady");
		expect(steady?.action).toEqual({
			kind: "preset",
			preset: STEADY_PRESET,
		});
		const saved = commands.find(
			(command) => command.id === "preset-saved-Night",
		);
		expect(saved?.action).toMatchObject({
			kind: "preset",
			preset: { name: "Night", mode: "pacer" },
		});
	});

	it("includes sticky toggles with active state from settings, sound prefs and mute", () => {
		const commands = buildCommands({
			...base,
			beds: ["rain"],
			muted: true,
			tick: false,
			settings: {
				...DEFAULT_READER_SETTINGS,
				punctuationPauses: false,
				bionic: true,
			},
		});
		const sticky = Object.fromEntries(
			commands
				.filter((command) => command.sticky)
				.map((command) => [command.id, command.active]),
		);
		expect(sticky).toEqual({
			"toggle-punctuation": false,
			"toggle-word-tick": false,
			"toggle-bionic": true,
			"toggle-mute": true,
		});
		expect(commands.find((command) => command.id === "bed-rain")?.active).toBe(
			true,
		);
	});

	it("has no reader-scoped commands until a document is open", () => {
		const commandIds = ids(buildCommands(base));
		expect(commandIds).not.toContain("zone-study");
		expect(commandIds).not.toContain("mode-rsvp");
		expect(commandIds).not.toContain("chapter-0");
		expect(commandIds).not.toContain("jump-percent");
	});

	it("offers Set WPM with no text open, for the Usual Speed", () => {
		const commands = buildCommands(base);
		const wpm = commands.find((command) => command.id === "set-wpm");
		expect(wpm?.input).toMatchObject({
			kind: "wpm",
			initial: String(base.settings.wpm),
		});
	});

	it("filters by word prefix across labels and aliases", () => {
		const commands = buildCommands(base);
		expect(
			filterCommands(commands, "edit").map((command) => command.id),
		).toContain("theme-editorial");
		expect(
			filterCommands(commands, "steady").map((command) => command.id),
		).toContain("preset-steady");
		expect(
			filterCommands(commands, "long article").map((command) => command.id),
		).toContain("document-doc-1");
	});
});

describe("reader-scoped commands", () => {
	const reader = {
		modeId: "pacer",
		modes: [{ id: "rsvp" }, { id: "pacer" }, { id: "ticker" }],
		chapters: [{ title: "Opening" }, { title: "Middle" }],
		usesWpm: true,
	};

	it("exposes Speed Zones, Reading Modes, Chapters, Set WPM and Jump to % when a document is open", () => {
		const commands = buildCommands({
			...base,
			settings: { ...DEFAULT_READER_SETTINGS, wpm: 280 },
			reader,
		});
		const commandIds = ids(commands);
		for (const id of [
			"zone-study",
			"zone-read",
			"zone-skim",
			"mode-rsvp",
			"mode-pacer",
			"mode-ticker",
			"chapter-0",
			"chapter-1",
			"set-wpm",
			"jump-percent",
		]) {
			expect(commandIds).toContain(id);
		}
		expect(commands.find((command) => command.id === "zone-read")?.active).toBe(
			true,
		);
		expect(
			commands.find((command) => command.id === "mode-pacer")?.active,
		).toBe(true);
		const wpm = commands.find((command) => command.id === "set-wpm");
		expect(wpm?.input).toMatchObject({ kind: "wpm", initial: "280" });
		expect(
			commands.find((command) => command.id === "zone-skim")?.action,
		).toEqual({ kind: "wpm", wpm: 400 });
	});

	it("leaves Speed Zones and Set WPM out in a mode that has no reading speed", () => {
		const commandIds = ids(
			buildCommands({
				...base,
				reader: { ...reader, usesWpm: false, modeId: "listen" },
			}),
		);
		expect(commandIds).not.toContain("zone-study");
		expect(commandIds).not.toContain("set-wpm");
		expect(commandIds).toContain("jump-percent");
		expect(commandIds).toContain("mode-pacer");
	});

	const withListen = {
		...reader,
		modes: [...reader.modes, { id: "listen" }],
	};

	it("offers Voice in RSVP and Back to RSVP in Listen, with the button's words", () => {
		const inRsvp = buildCommands({
			...base,
			reader: { ...withListen, modeId: "rsvp" },
		}).filter((command) => command.id === "voice-switch");
		expect(inRsvp).toHaveLength(1);
		expect(inRsvp[0]).toMatchObject({
			label: "Voice",
			action: { kind: "voice-switch" },
		});
		const inListen = buildCommands({
			...base,
			reader: { ...withListen, modeId: "listen", usesWpm: false },
		}).filter((command) => command.id === "voice-switch");
		expect(inListen).toHaveLength(1);
		expect(inListen[0]).toMatchObject({
			label: "Back to RSVP",
			action: { kind: "voice-switch" },
		});
		expect(
			filterCommands(
				buildCommands({ ...base, reader: { ...withListen, modeId: "rsvp" } }),
				"voice",
			)[0]?.id,
		).toBe("voice-switch");
	});

	it("leaves the voice switch out in Pacer and Ticker, and where Listen is not offered", () => {
		for (const modeId of ["pacer", "ticker"]) {
			expect(
				ids(buildCommands({ ...base, reader: { ...withListen, modeId } })),
			).not.toContain("voice-switch");
		}
		expect(
			ids(buildCommands({ ...base, reader: { ...reader, modeId: "rsvp" } })),
		).not.toContain("voice-switch");
	});

	it("omits chapter commands when the document has no chapters", () => {
		const commandIds = ids(
			buildCommands({
				...base,
				reader: { ...reader, chapters: [] },
			}),
		);
		expect(commandIds.some((id) => id.startsWith("chapter-"))).toBe(false);
	});

	it("offers highlight commands only while paused, and selection highlight when selected", () => {
		const playing = ids(
			buildCommands({
				...base,
				reader: { ...reader, paused: false, hasSelection: true },
			}),
		);
		expect(playing).not.toContain("highlight-sentence");
		expect(playing).not.toContain("highlight-selection");

		const paused = buildCommands({
			...base,
			reader: { ...reader, paused: true, hasSelection: false },
		});
		expect(ids(paused)).toContain("highlight-sentence");
		expect(ids(paused)).not.toContain("highlight-selection");
		expect(paused.find((c) => c.id === "highlight-sentence")?.action).toEqual({
			kind: "highlight-sentence",
		});

		const pausedWithSelection = buildCommands({
			...base,
			reader: { ...reader, paused: true, hasSelection: true },
		});
		expect(ids(pausedWithSelection)).toContain("highlight-sentence");
		expect(ids(pausedWithSelection)).toContain("highlight-selection");
		expect(
			pausedWithSelection.find((c) => c.id === "highlight-selection")?.action,
		).toEqual({ kind: "highlight-selection" });

		const disabled = ids(
			buildCommands({
				...base,
				reader: { ...reader, paused: true, canHighlight: false },
			}),
		);
		expect(disabled).not.toContain("highlight-sentence");
	});
});
