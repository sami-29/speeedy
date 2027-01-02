import type { BackUnit } from "@speeedy/engine";
import { WPM_BIG_STEP, WPM_STEP } from "./wpm.ts";

/** What a key press asks the reader to do. */
export type ReaderCommand =
	| { kind: "toggle" }
	| { kind: "back"; unit: BackUnit }
	| { kind: "skip"; unit: BackUnit }
	| { kind: "back-words" }
	| { kind: "speed"; delta: number }
	| { kind: "mode"; step: 1 | -1 }
	| { kind: "focus" }
	| { kind: "highlight" }
	| { kind: "mute" }
	| { kind: "help" };

/** The part of the event target that decides whether a key is ours. */
export type KeyTarget = {
	tagName?: string;
	role?: string | null;
	isContentEditable?: boolean;
};

export type KeyInput = {
	key: string;
	shiftKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
	altKey: boolean;
	target?: KeyTarget;
};

const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
/** Space presses these, so the reader leaves Space to them. */
const PRESSABLE = new Set(["BUTTON", "A", "SUMMARY"]);
const ARROWS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/**
 * The reader command for a key press, or undefined when the key is not ours: held with
 * Ctrl, Meta or Alt; typed into a field; Space on a focused button or link, which presses
 * it; the arrows on a focused slider, which moves it. The left arrow goes back a sentence,
 * with Shift a paragraph, and C a chapter; the right arrow skips ahead a sentence, with
 * Shift a paragraph, and ] a chapter.
 */
export function commandForKey(event: KeyInput): ReaderCommand | undefined {
	if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
	const tag = event.target?.tagName?.toUpperCase() ?? "";
	if (FIELDS.has(tag) || event.target?.isContentEditable) return undefined;
	const { key, shiftKey } = event;

	if (key === " " || key === "Spacebar") {
		return PRESSABLE.has(tag) ? undefined : { kind: "toggle" };
	}
	if (key === "k" || key === "K") return { kind: "toggle" };
	if (key === "m" || key === "M") {
		return { kind: "mode", step: shiftKey ? -1 : 1 };
	}
	if (key === "c" || key === "C") return { kind: "back", unit: "chapter" };
	if (key === "]") return { kind: "skip", unit: "chapter" };
	if (key === "j" || key === "J") return { kind: "back-words" };
	if (key === "f" || key === "F") return { kind: "focus" };
	if (key === "h" || key === "H") return { kind: "highlight" };
	if (key === "?") return { kind: "help" };
	if (shiftKey && (key === "s" || key === "S")) return { kind: "mute" };

	if (ARROWS.has(key) && event.target?.role === "slider") return undefined;
	switch (key) {
		case "ArrowLeft":
			return { kind: "back", unit: shiftKey ? "paragraph" : "sentence" };
		case "ArrowRight":
			return { kind: "skip", unit: shiftKey ? "paragraph" : "sentence" };
		case "ArrowUp":
			return { kind: "speed", delta: shiftKey ? WPM_BIG_STEP : WPM_STEP };
		case "ArrowDown":
			return { kind: "speed", delta: -(shiftKey ? WPM_BIG_STEP : WPM_STEP) };
		default:
			return undefined;
	}
}

export type ShortcutId =
	| "toggle"
	| "back"
	| "skip"
	| "back_paragraph"
	| "skip_paragraph"
	| "back_chapter"
	| "skip_chapter"
	| "back_words"
	| "speed"
	| "speed_big"
	| "mode"
	| "focus"
	| "highlight"
	| "mute"
	| "help";

/** The shortcuts the list shows, in order. The reader supplies the wording. */
export const SHORTCUTS: readonly { id: ShortcutId; keys: string[] }[] = [
	{ id: "toggle", keys: ["Space", "K"] },
	{ id: "back", keys: ["←"] },
	{ id: "skip", keys: ["→"] },
	{ id: "back_paragraph", keys: ["Shift", "←"] },
	{ id: "skip_paragraph", keys: ["Shift", "→"] },
	{ id: "back_chapter", keys: ["C"] },
	{ id: "skip_chapter", keys: ["]"] },
	{ id: "back_words", keys: ["J"] },
	{ id: "speed", keys: ["↑", "↓"] },
	{ id: "speed_big", keys: ["Shift", "↑", "↓"] },
	{ id: "mode", keys: ["M"] },
	{ id: "focus", keys: ["F"] },
	{ id: "highlight", keys: ["H"] },
	{ id: "mute", keys: ["Shift", "S"] },
	{ id: "help", keys: ["?"] },
];

/**
 * The rewinds, shortest first. Each is a button and a key; `keyshortcuts` is the key as
 * ARIA names it, so assistive technology can announce it.
 */
export const REWINDS: readonly {
	unit: BackUnit;
	shortcut: ShortcutId;
	keyshortcuts: string;
}[] = [
	{ unit: "sentence", shortcut: "back", keyshortcuts: "ArrowLeft" },
	{
		unit: "paragraph",
		shortcut: "back_paragraph",
		keyshortcuts: "Shift+ArrowLeft",
	},
	{ unit: "chapter", shortcut: "back_chapter", keyshortcuts: "C" },
];

/** The forward skip buttons shown in the transport bar. */
export const SKIPS: readonly {
	unit: Exclude<BackUnit, "sentence">;
	shortcut: ShortcutId;
	keyshortcuts: string;
}[] = [
	{
		unit: "paragraph",
		shortcut: "skip_paragraph",
		keyshortcuts: "Shift+ArrowRight",
	},
	{ unit: "chapter", shortcut: "skip_chapter", keyshortcuts: "]" },
];

/** The rewind by the reader's own number of words: a button and a key beside the units. */
export const WORD_REWIND: { shortcut: ShortcutId; keyshortcuts: string } = {
	shortcut: "back_words",
	keyshortcuts: "J",
};

/** The id of the mode `step` places after `current`, wrapping around. */
export function nextMode(
	ids: readonly string[],
	current: string,
	step: 1 | -1,
): string {
	const at = ids.indexOf(current);
	if (at < 0) return ids[0] ?? current;
	return ids[(at + step + ids.length) % ids.length] ?? current;
}
