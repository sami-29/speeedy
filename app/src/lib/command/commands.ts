import { BED_IDS, type BedId } from "#lib/audio/beds.ts";
import { SOUND_SET_IDS, type SoundSetId } from "#lib/audio/sets.ts";
import { m } from "#lib/paraglide/messages.js";
import {
	builtinPresetName,
	modeName,
	zoneName,
	zoneRange,
} from "#lib/reader/copy.ts";
import {
	FONT_FAMILIES,
	FONT_NAMES,
	type FontFamily,
} from "#lib/reader/display/settings.ts";
import { type ModeId, voiceSwitch } from "#lib/reader/modes.ts";
import {
	BUILTIN_PRESETS,
	type Preset,
	type PresetSource,
} from "#lib/reader/presets.ts";
import type { ReaderSettings } from "#lib/reader/settings.ts";
import { SPEED_ZONES, zoneFor } from "#lib/reader/zones.ts";
import type { SavedTheme } from "#lib/saved-themes.ts";
import {
	APPEARANCES,
	type Appearance,
	THEME_FAMILIES,
	type ThemeFamily,
} from "#lib/theme.ts";

export type CommandInputKind = "wpm" | "percent";

export type CommandInput = {
	kind: CommandInputKind;
	label: string;
	/** What the field starts with, selected so typing replaces it. */
	initial: string;
	unit: string;
	placeholder: string;
};

export type CommandAction =
	| { kind: "theme-family"; family: ThemeFamily | SavedTheme }
	| { kind: "appearance"; appearance: Appearance }
	| { kind: "sound-set"; set: SoundSetId }
	| { kind: "bed"; bed: BedId }
	| { kind: "preset"; preset: PresetSource }
	| { kind: "open-document"; id: string }
	| { kind: "route"; path: string }
	| { kind: "toggle-punctuation" }
	| { kind: "toggle-bionic" }
	| { kind: "toggle-mute" }
	| { kind: "toggle-word-tick" }
	| { kind: "wpm"; wpm: number }
	| { kind: "mode"; modeId: ModeId }
	| { kind: "voice-switch" }
	| { kind: "highlight-sentence" }
	| { kind: "highlight-selection" }
	| { kind: "chapter"; index: number }
	| { kind: "font"; family: FontFamily }
	| { kind: "jump-percent"; percent: number };

export type PreviewAction =
	| { kind: "theme-family"; family: ThemeFamily | SavedTheme }
	| { kind: "appearance"; appearance: Appearance }
	| { kind: "sound-set"; set: SoundSetId }
	| { kind: "font"; family: FontFamily };

export type CommandItem = {
	id: string;
	label: string;
	aliases?: readonly string[];
	hint?: string;
	/** Whether the option is the current one; refreshed in place after a sticky toggle. */
	active?: boolean;
	/** Runs without closing the palette. */
	sticky?: boolean;
	input?: CommandInput;
	preview?: PreviewAction;
	action?: CommandAction;
	subgroup?: readonly CommandItem[];
};

/** A document the palette can open from the Library. */
export type CommandDocument = {
	id: string;
	title: string;
};

export type CommandCatalogContext = {
	family: ThemeFamily;
	savedThemes?: readonly SavedTheme[];
	activeThemeId?: string;
	appearance: Appearance;
	soundSet: SoundSetId;
	beds: readonly BedId[];
	muted: boolean;
	tick: boolean;
	presets: readonly Preset[];
	documents: readonly CommandDocument[];
	/** The open reader's settings, or the saved ones when no Document is open. */
	settings: ReaderSettings;
	/** Present while a Document is open in the reader. */
	reader?: {
		modeId: ModeId;
		modes: readonly { id: ModeId }[];
		chapters: readonly { title: string }[];
		usesWpm: boolean;
		paused?: boolean;
		canHighlight?: boolean;
		hasSelection?: boolean;
	};
};

const themeName = (family: ThemeFamily): string =>
	({
		speeedy: m.theme_speeedy,
		editorial: m.theme_editorial,
		cozy: m.theme_cozy,
	})[family]();

const appearanceName = (appearance: Appearance): string =>
	({
		system: m.theme_system,
		light: m.theme_light,
		dark: m.theme_dark,
	})[appearance]();

const soundSetName = (set: SoundSetId): string =>
	({
		speeedy: m.sound_set_speeedy,
		softpop: m.sound_set_softpop,
		woodblock: m.sound_set_woodblock,
		typewriter: m.sound_set_typewriter,
		glass: m.sound_set_glass,
	})[set]();

const bedName = (bed: BedId): string =>
	({
		white: m.sound_ambient_white,
		pink: m.sound_ambient_pink,
		brown: m.sound_ambient_brown,
		rain: m.sound_ambient_rain,
		cafe: m.sound_ambient_cafe,
		fire: m.sound_ambient_fire,
	})[bed]();

const fontName = (family: FontFamily): string =>
	family === "theme" ? m.reader_font_theme() : FONT_NAMES[family];

const route = (path: string, label: string): CommandItem => ({
	id: `route-${path.slice(1).replaceAll("/", "-")}`,
	label: m.command_go_route({ page: label }),
	aliases: ["go to", "navigate", "route", "page", label],
	action: { kind: "route", path },
});

/** Set WPM: the open text's speed, or the Usual Speed when no text is open. */
const setWpm = (wpm: number): CommandItem => ({
	id: "set-wpm",
	label: m.command_set_wpm(),
	aliases: ["speed", "words per minute", "set speed"],
	input: {
		kind: "wpm",
		label: m.command_set_wpm(),
		initial: String(wpm),
		unit: m.reader_wpm_unit(),
		placeholder: m.command_wpm_placeholder(),
	},
});

/** The command roster for the app shell: global commands, plus reader commands when a text is open. */
export function buildCommands(ctx: CommandCatalogContext): CommandItem[] {
	const commands: CommandItem[] = [];

	// With no text open, Set WPM sets the Usual Speed. Listen has no reading speed to set.
	if (!ctx.reader) commands.push(setWpm(ctx.settings.wpm));
	if (ctx.reader) {
		const reader = ctx.reader;
		if (reader.usesWpm) {
			const currentZone = zoneFor(ctx.settings.wpm);
			for (const zone of SPEED_ZONES) {
				commands.push({
					id: `zone-${zone.id}`,
					label: zoneName(zone.id),
					aliases: ["speed zone", zone.id],
					hint: zoneRange(zone),
					active: currentZone.id === zone.id,
					action: { kind: "wpm", wpm: zone.target },
				});
			}
		}
		for (const mode of reader.modes) {
			commands.push({
				id: `mode-${mode.id}`,
				label: modeName(mode.id),
				aliases: ["reading mode", "mode"],
				active: reader.modeId === mode.id,
				action: { kind: "mode", modeId: mode.id },
			});
		}
		// The Voice button's action, in the button's words. It has no key of its own.
		const voice = voiceSwitch(reader.modes, reader.modeId);
		if (voice) {
			commands.push({
				id: "voice-switch",
				label:
					voice.to === "listen" ? m.reader_voice() : m.reader_back_to_rsvp(),
				aliases:
					voice.to === "listen"
						? ["voice", "listen", "read aloud", "one word", "speak"]
						: ["rsvp", "silent", "back", "voice off"],
				action: { kind: "voice-switch" },
			});
		}
		if (reader.paused && reader.canHighlight !== false) {
			commands.push({
				id: "highlight-sentence",
				label: m.command_highlight_sentence(),
				aliases: ["highlight", "mark", "passage", "sentence"],
				hint: "H",
				action: { kind: "highlight-sentence" },
			});
			if (reader.hasSelection) {
				commands.push({
					id: "highlight-selection",
					label: m.command_highlight_selection(),
					aliases: ["highlight", "mark", "passage", "selection"],
					action: { kind: "highlight-selection" },
				});
			}
		}
		reader.chapters.forEach((chapter, index) => {
			commands.push({
				id: `chapter-${index}`,
				label: m.command_chapter({ title: chapter.title }),
				aliases: ["chapter", "chapters", chapter.title],
				action: { kind: "chapter", index },
			});
		});
		if (reader.usesWpm) commands.push(setWpm(ctx.settings.wpm));
		commands.push({
			id: "jump-percent",
			label: m.command_jump_percent(),
			aliases: ["position", "progress", "go to", "jump"],
			input: {
				kind: "percent",
				label: m.command_jump_percent(),
				initial: "",
				unit: "%",
				placeholder: m.command_percent_placeholder(),
			},
		});
	}

	const themeCommands: CommandItem[] = THEME_FAMILIES.map((family) => ({
		id: `theme-${family}`,
		label: m.command_theme({ name: themeName(family) }),
		aliases: ["theme", "colour", "color"],
		active: !ctx.activeThemeId && ctx.family === family,
		preview: { kind: "theme-family", family },
		action: { kind: "theme-family", family },
	}));
	for (const theme of ctx.savedThemes ?? []) {
		themeCommands.push({
			id: `theme-custom-${theme.id}`,
			label: m.command_theme({ name: theme.name }),
			aliases: ["theme", "colour", "color"],
			active: ctx.activeThemeId === theme.id,
			preview: { kind: "theme-family", family: theme },
			action: { kind: "theme-family", family: theme },
		});
	}
	commands.push({
		id: "themes",
		label: m.command_all_themes(),
		aliases: ["themes", "theme picker", "browse themes"],
		subgroup: themeCommands,
	});
	commands.push(...themeCommands);

	for (const appearance of APPEARANCES) {
		commands.push({
			id: `appearance-${appearance}`,
			label: m.command_appearance({ name: appearanceName(appearance) }),
			aliases: ["appearance", "scheme", "colour scheme", "color scheme"],
			active: ctx.appearance === appearance,
			preview: { kind: "appearance", appearance },
			action: { kind: "appearance", appearance },
		});
	}

	for (const set of SOUND_SET_IDS) {
		commands.push({
			id: `sound-set-${set}`,
			label: m.command_sound_set({ name: soundSetName(set) }),
			aliases: ["sound set", "sound", "audio", set],
			active: ctx.soundSet === set,
			preview: { kind: "sound-set", set },
			action: { kind: "sound-set", set },
		});
	}

	for (const bed of BED_IDS) {
		commands.push({
			id: `bed-${bed}`,
			label: m.command_ambient({ name: bedName(bed) }),
			aliases: ["ambient bed", "ambient", "bed", "sound", bed],
			active: ctx.beds.includes(bed),
			action: { kind: "bed", bed },
		});
	}

	for (const preset of BUILTIN_PRESETS) {
		const name = builtinPresetName(preset.id);
		commands.push({
			id: `preset-${preset.id}`,
			label: m.command_preset({ name }),
			aliases: ["preset", "pacing", name],
			action: { kind: "preset", preset },
		});
	}
	for (const preset of ctx.presets) {
		commands.push({
			id: `preset-saved-${preset.name}`,
			label: m.command_preset({ name: preset.name }),
			aliases: ["preset", preset.name],
			action: { kind: "preset", preset },
		});
	}

	for (const doc of ctx.documents) {
		commands.push({
			id: `document-${doc.id}`,
			label: m.command_open_document({ title: doc.title }),
			aliases: ["library", "document", "open", "read", doc.title],
			action: { kind: "open-document", id: doc.id },
		});
	}

	commands.push(
		route("/library", m.nav_library()),
		route("/reader", m.nav_reader()),
		route("/stats", m.nav_stats()),
		route("/training", m.nav_training()),
		route("/training/course", m.course_name()),
		route("/account", m.nav_account()),
		route("/changelog", m.command_route_changelog()),
	);

	commands.push(
		{
			id: "toggle-punctuation",
			label: m.reader_punctuation(),
			aliases: ["pause punctuation steady pauses"],
			sticky: true,
			active: ctx.settings.punctuationPauses,
			action: { kind: "toggle-punctuation" },
		},
		{
			id: "toggle-word-tick",
			label: m.command_word_tick(),
			aliases: ["tick on each word", "tick", "sound"],
			sticky: true,
			active: ctx.tick,
			action: { kind: "toggle-word-tick" },
		},
		{
			id: "toggle-bionic",
			label: m.command_bionic(),
			aliases: ["bionic emphasis", "emphasis", "bold"],
			sticky: true,
			active: ctx.settings.bionic,
			action: { kind: "toggle-bionic" },
		},
		{
			id: "toggle-mute",
			label: m.command_mute(),
			aliases: ["mute all sounds", "silence", "sound", "speaker"],
			sticky: true,
			active: ctx.muted,
			action: { kind: "toggle-mute" },
		},
	);

	for (const family of FONT_FAMILIES) {
		const name = fontName(family);
		commands.push({
			id: `font-${family}`,
			label: m.command_font({ name }),
			aliases: [
				"reading font",
				"font",
				family === "theme" ? "theme font" : name,
			],
			active: ctx.settings.fontFamily === family,
			preview: { kind: "font", family },
			action: { kind: "font", family },
		});
	}

	return commands;
}
