import {
	type ClockKind,
	createRegistry,
	type Document,
} from "@speeedy/contracts";
import type { Clock, Engine } from "@speeedy/engine";
import type { Component } from "svelte";
import type { Highlight } from "#lib/highlights/model.ts";
import {
	DISPLAY_SETTING_IDS,
	type DisplaySettings,
	TEXT_SETTING_IDS,
} from "./display/settings.ts";
import type { ListenViewChoice } from "./listen/prefs.ts";
import type { PauseView } from "./settings.ts";

/** What every Reading Mode view receives from the reader shell. */
export type ModeProps = {
	/** The Engine the shell controls. The view shows its Frames and starts playing it. */
	engine: Engine;
	/** The text being read, for the modes that show it (Pacer). Ticker shows the Frames. */
	doc: Document;
	/** The reader's Highlights for this text, drawn in the paused full text. */
	highlights?: readonly Highlight[];
	/** Start playing at once: after a switch of mode mid-read. A text opens with it false. */
	autoplay?: boolean;
	/**
	 * The Clock this mode declared. The Engine runs on it while the mode is open; a mode on
	 * the timer Clock has no use for it, but Listen pushes the speech Clock with what it hears.
	 */
	clock: Clock;
	/** BCP 47 tag of the text, `und` when it is not known. */
	language?: string;
	/** The text's title, or null when it has none (Listen names it to the device). */
	title?: string | null;
	/** What a mode that shows one word at a time shows while paused (RSVP). */
	pauseView?: PauseView;
	/** How the words look: render only, never the Timeline. */
	aids?: DisplaySettings;
	/** The number on show while the start countdown runs, or null (RSVP). */
	count?: number | null;
	/**
	 * Start reading as the Play button does, going back to the sentence after a long pause:
	 * for a play that comes from outside the page (Listen's lock screen and headset).
	 */
	play?: () => void;
};

/**
 * A Reading Mode's id in the registry. Modes register at runtime, so the registry types it as
 * a string; this names what the string is.
 */
export type ModeId = string;

/** The Reading Mode the reader opens in, and the fallback for a preset with no mode. */
export const DEFAULT_MODE_ID: ModeId = "rsvp";

/** A mode's view is loaded on demand, so the registry carries no component code. */
export type ModeView = () => Promise<{ default: Component<ModeProps> }>;

/** The Reading Modes the reader shell can open. */
export const readerModes = createRegistry<ModeView>();

readerModes.register({
	kind: "mode",
	id: "rsvp",
	analyticsValue: "rsvp",
	view: () => import("./RsvpView.svelte"),
	pacingRules: ["base-wpm", "smart-speed", "punctuation-pauses", "ramp"],
	clock: "timer",
	settingsUsed: [
		"wpm",
		"chunkSize",
		"smartSpeed",
		"punctuationPauses",
		"sentencePause",
		"paragraphPause",
		"commaPause",
		"asidePause",
		"speedRamp",
		"rampTarget",
		"rampLength",
		"rewindStep",
		"countdown",
		"backToSentence",
		"pauseView",
		...DISPLAY_SETTING_IDS,
	],
});

/** The modes that show running text at the reader's speed: Pacer and Ticker. */
const RUNNING_TEXT = {
	pacingRules: ["base-wpm", "smart-speed", "punctuation-pauses", "ramp"],
	clock: "timer",
	settingsUsed: [
		"wpm",
		"chunkSize",
		"smartSpeed",
		"punctuationPauses",
		"sentencePause",
		"paragraphPause",
		"commaPause",
		"asidePause",
		"speedRamp",
		"rampTarget",
		"rampLength",
		"rewindStep",
		"backToSentence",
		...TEXT_SETTING_IDS,
	],
} as const;

readerModes.register({
	kind: "mode",
	id: "pacer",
	analyticsValue: "pacer",
	view: () => import("./PacerView.svelte"),
	...RUNNING_TEXT,
});

readerModes.register({
	kind: "mode",
	id: "ticker",
	analyticsValue: "ticker",
	view: () => import("./TickerView.svelte"),
	...RUNNING_TEXT,
});

readerModes.register({
	kind: "mode",
	id: "listen",
	analyticsValue: "listen",
	view: () => import("./ListenView.svelte"),
	// The voice sets the pace, not the reader's speed, so no pacing rule shapes its time.
	pacingRules: [],
	clock: "web-speech",
	settingsUsed: ["voice", "voiceRate", "backToSentence", ...TEXT_SETTING_IDS],
});

/** What does not apply to Listen's One-word view: the voice says one word at a time, unfaded. */
const NOT_ONE_WORD: readonly string[] = [
	"peripheral",
	"peripheralCount",
	"fadeWords",
];

/**
 * The settings that change something in this mode as the reader sees it now. Listen's
 * One-word view draws its word as RSVP does, so it adds the paused view and RSVP's word
 * settings to Listen's own.
 */
export function settingsShown(
	mode: { id: ModeId; settingsUsed: readonly string[] },
	listenView: ListenViewChoice,
): readonly string[] {
	if (mode.id !== "listen" || listenView !== "word") return mode.settingsUsed;
	const word = DISPLAY_SETTING_IDS.filter((id) => !NOT_ONE_WORD.includes(id));
	return [...new Set([...mode.settingsUsed, "pauseView", ...word])];
}

/**
 * A visual mode pauses when its tab is hidden, so the reader does not lose text they never
 * saw. A mode on the audio or speech Clock (Listen) keeps playing.
 */
export const pausesWhenHidden = (mode: { clock: ClockKind }): boolean =>
	mode.clock === "timer";

/**
 * The Voice button's way: RSVP to Listen's One-word view, and Listen back to RSVP. Pacer and
 * Ticker have neither, and nor does a reader whose mode switch does not offer both modes.
 */
export function voiceSwitch(
	modes: readonly { id: ModeId }[],
	modeId: ModeId,
): { to: "listen" | "rsvp" } | undefined {
	const offered = (id: ModeId) => modes.some((mode) => mode.id === id);
	if (!offered("rsvp") || !offered("listen")) return undefined;
	if (modeId === "rsvp") return { to: "listen" };
	if (modeId === "listen") return { to: "rsvp" };
	return undefined;
}
