import type { Frame } from "@speeedy/engine";
import type { DisplaySettings } from "./settings.ts";

/** A stretch of a flash, bold or not. */
export type Segment = { text: string; strong: boolean };

/** A flash as drawn: what sits left of the pivot letter, the letter, and what follows. */
export type FlashParts = {
	before: Segment[];
	pivot: Segment[];
	after: Segment[];
};

/** What to draw for a Frame. The Frame is only read: its text and timing stay as they are. */
export function flashParts(
	_frame: Pick<Frame, "text">,
	_settings: Pick<
		DisplaySettings,
		"bionic" | "focusPosition" | "hidePunctuation"
	>,
): FlashParts {
	return { before: [], pivot: [], after: [] };
}

/** The colour a flash takes for being quoted or an aside. Quotes win where both apply. */
export function flashTint(
	_frame: Pick<Frame, "text" | "words" | "context">,
	_settings: Pick<DisplaySettings, "colourQuotes" | "colourAsides">,
): "quote" | "aside" | null {
	return null;
}

/** Up to `count` words on each side of the Frame at `index`, in reading order. */
export function peripheralWords(
	_frames: readonly Pick<Frame, "text">[],
	_index: number,
	_count: number,
	_hidePunctuation: boolean,
): { before: string; after: string } {
	return { before: "", after: "" };
}
