import type { EngineSettings } from "@speeedy/engine";

/**
 * The largest word, in CSS px, that a Theme's flash animates. Past it a long, heavy capital
 * word fading in from 30% can light up more than WCAG 2.2's flash area (SC 2.3.1: a quarter
 * of a 341 x 256 field, more than three times a second), so the word is drawn at once
 * instead. Measured in every Speeedy face and Custom Theme, the worst fade at 92 px is about
 * 9% under that area; at 105 px it is over. On a wide screen 92 px is a text size of about
 * 120% in the Speeedy face, so the default size keeps its fade; a phone's largest word is
 * below it. `e2e/word-flash.spec.ts` measures the fade on both sides of it.
 */
export const FLASH_MAX_FONT_PX = 92;

/*
 * Holding large words back at speed (ticket 141). A word changing for a very different one
 * changes most of its pixels, once per word. More than three flashes a second takes seven
 * changes in a second, so only a word shown for less than a sixth of a second can flash too
 * often. While playing that fast, words are drawn no larger than the sizes below, measured
 * with `test/flash-limits.ts` in every Theme, light and dark, every reading face, at the
 * heaviest weight (`.planning/research/word-flash-2026-12-28.md`, "Ticket 141").
 */

/**
 * The shortest Frame, in ms, that cannot flash more than three times a second: six of them
 * last a second even when one is shown a 60 Hz refresh late (169.4 ms), rounded up. 350 WPM
 * stays under it, 360 does not.
 */
export const HOLD_FRAME_MS = 170;

/**
 * The largest single word, in drawn CSS px, while playing faster than `HOLD_FRAME_MS`. The
 * worst measured at it, prose in Editorial, is 6% under the flash area; at 114 px it is
 * under by less than 1%.
 */
export const WORD_HOLD_PX = 110;

/**
 * The same with Words around on, whose rows change on every word too, so they are held at
 * their size at 100% text size. Editorial defaults to 88 px on a wide screen. At 88 px
 * without a fade, OpenDyslexic on a 2560 px screen is 4% under the flash area. At 99 px
 * Editorial prose exceeds the limit.
 */
export const WORD_HOLD_AROUND_PX = 88;

/**
 * At speed with Words around on, fade up to the measured size at 110% in Speeedy.
 * Eight heavy capitals alternating with "i" on a 2560 px screen reached 20,821 px²,
 * 4.6% below the limit. At 120% the fade exceeds it (ticket 141).
 */
export const FLASH_MAX_AROUND_PX = 83.248;

/**
 * Smart Speed's fastest word lasts this much less than the set speed's (`smartSpeedRule` in
 * the Engine: words of three letters or fewer, and common English words).
 */
export const SMART_SPEED_FASTEST = 1.3;

/** How long a word takes to fade in, in ms. `WordStage.svelte` sets the animation to it. */
export const FADE_MS = 80;

/** The settings that decide how short a Frame can be. */
export type HoldPace = Pick<
	EngineSettings,
	| "wpm"
	| "smartSpeed"
	| "rampSpanWords"
	| "rampStart"
	| "rampEnd"
	| "sprintEveryWords"
	| "sprintWords"
	| "sprintSpeedup"
>;

/**
 * The shortest time a Frame can be on screen at these settings, in ms. A chunk counts as one
 * word, as a chunk that ends a sentence can hold just one. Pauses only lengthen Frames; Smart
 * Speed, a ramp's fastest point and a sprint shorten them.
 */
export function shortestFrameMs(pace: HoldPace): number {
	let speedUp = pace.smartSpeed ? SMART_SPEED_FASTEST : 1;
	if (pace.rampSpanWords > 0) {
		speedUp *= Math.max(1, pace.rampStart, pace.rampEnd);
	}
	if (pace.sprintEveryWords > 0 && pace.sprintWords > 0) {
		speedUp *= Math.max(1, pace.sprintSpeedup);
	}
	return 60_000 / pace.wpm / speedUp;
}

/**
 * The largest a single word is drawn while playing at this pace, in CSS px, or null when
 * Frames last long enough that no word can flash too often. The ceiling is the same
 * for every Frame.
 */
export function wordHold(pace: HoldPace, peripheral: boolean): number | null {
	if (shortestFrameMs(pace) >= HOLD_FRAME_MS) return null;
	return peripheral ? WORD_HOLD_AROUND_PX : WORD_HOLD_PX;
}

/**
 * Whether words fade in at this pace. When a word can be gone before its fade ends it would
 * never be drawn in full, so every word appears at once: above 750 WPM, or about 575 with
 * Smart Speed.
 */
export function fadesIn(pace: HoldPace, fadeWords: boolean): boolean {
	return fadeWords && shortestFrameMs(pace) >= FADE_MS;
}

const clamp = (low: number, value: number, high: number) =>
	Math.min(Math.max(value, low), high);

/**
 * A single word's size as the stage's CSS draws it (`WordStage.svelte`):
 * `clamp(2.25rem, 1rem + 5.5vw, 5.5rem)`, times its face's scale and the text size.
 */
export const wordPx = (at: {
	/** The viewport's width, in CSS px. */
	width: number;
	/** Computed size of one rem, in CSS px. */
	rootPx: number;
	wordScale: number;
	textSize: number;
}): number =>
	clamp(2.25 * at.rootPx, at.rootPx + 0.055 * at.width, 5.5 * at.rootPx) *
	at.wordScale *
	(at.textSize / 100);

/** Whether a reading at these settings has its words held while it plays. */
export function heldNow(
	pace: HoldPace,
	at: Parameters<typeof wordPx>[0] & { peripheral: boolean },
): boolean {
	const hold = wordHold(pace, at.peripheral);
	if (hold === null) return false;
	return wordPx(at) > hold || (at.peripheral && at.textSize > 100);
}
