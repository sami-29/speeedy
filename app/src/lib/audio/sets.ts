/**
 * Speeedy's sounds as plain data: the Sound Sets, the Word Tick's pitches and the Pomodoro
 * chimes. All are synthesized (synth.ts); the values were tuned by ear against 1.x's.
 */
import { isSentenceEnd } from "@speeedy/engine/sentence";

export const SOUND_SET_IDS = [
	"speeedy",
	"softpop",
	"woodblock",
	"typewriter",
	"glass",
] as const;
export type SoundSetId = (typeof SOUND_SET_IDS)[number];

/** One synthesized note. */
export type Note = {
	wave: "sine" | "triangle" | "square";
	/** How long it rings. */
	seconds: number;
	/** How loud it is, as tuned (synth.ts scales it to the cue bus). */
	gain: number;
	/** The pitch glides to this multiple of itself as the note fades. 1 holds it. */
	sweep: number;
	/** How much of the note is noise instead of tone, from 0 to 1. */
	noise: number;
	/** Keep only the noise above this pitch. Without it, a band around twice the note. */
	highpass?: number;
};

export type SoundSet = {
	/** What a press and a Word Tick sound like. */
	blip: Note;
	/** What the Set multiplies a blip's pitch by. */
	pitch: number;
	/** A switch plays 1.x's two quick notes, or one low knock of the Set's own. */
	toggle: "two-note" | "knock";
};

const note = (
	wave: Note["wave"],
	seconds: number,
	gain: number,
	extra: Partial<Pick<Note, "sweep" | "noise" | "highpass">> = {},
): Note => ({ wave, seconds, gain, sweep: 1, noise: 0, ...extra });

/** Speeedy's own blip is 1.x's: a 12 ms sine. It is also each half of the two-note switch. */
const BLIP = note("sine", 0.012, 0.035);

export const SOUND_SETS: Record<SoundSetId, SoundSet> = {
	speeedy: { blip: BLIP, pitch: 1, toggle: "two-note" },
	softpop: {
		blip: note("sine", 0.045, 0.05, { sweep: 0.45 }),
		pitch: 0.7,
		toggle: "two-note",
	},
	woodblock: {
		blip: note("triangle", 0.03, 0.05, { sweep: 0.9, noise: 0.25 }),
		pitch: 1.4,
		toggle: "knock",
	},
	typewriter: {
		blip: note("square", 0.008, 0.012, { noise: 0.6, highpass: 2500 }),
		pitch: 2,
		toggle: "knock",
	},
	glass: { blip: note("sine", 0.12, 0.025), pitch: 2.1, toggle: "two-note" },
};

export const TWO_NOTE = { note: BLIP, hz: [880, 1100], gapSeconds: 0.01 };
export const KNOCK_HZ = 520;

/** What was pressed. A switch also stands for a checkbox or a radio button. */
export type PressKind = "button" | "link" | "toggle";
/** A link (and a screen's main button) sounds lower than a plain button. */
export const PRESS_HZ = { button: 880, link: 660 };

/** How a word ends, which sets the pitch of its tick. */
export type Punctuation = "sentence" | "clause" | "word";
export const TICK_HZ: Record<Punctuation, number> = {
	sentence: 660,
	clause: 780,
	word: 880,
};

/** A comma, semicolon or colon, possibly followed by closing quotes or brackets. */
const CLAUSE_END = /[,;:，；：][)\]}"'”’»›]*$/u;

/** The class of a Frame's trailing punctuation: that of its last word. */
export function punctuationOf(text: string): Punctuation {
	if (isSentenceEnd(text)) return "sentence";
	return CLAUSE_END.test(text) ? "clause" : "word";
}

/** The Pomodoro phases a chime announces. */
export const CHIME_IDS = ["focus", "break", "long-break"] as const;
export type ChimeId = (typeof CHIME_IDS)[number];

/** 1.x's arpeggios: focus rises C-E-G, a short break falls, a long one is a low C-G-C. */
export const CHIMES: Record<ChimeId, readonly number[]> = {
	focus: [523.25, 659.25, 783.99],
	break: [783.99, 659.25, 523.25],
	"long-break": [261.63, 392, 523.25],
};
export const CHIME_NOTE = note("sine", 0.5, 0.08);
export const CHIME_GAP_S = 0.18;

/** The chimes an achievement can unlock with. Fifth is the default. */
export const UNLOCK_CHIME_IDS = ["fifth", "bell", "three", "blips"] as const;
export type UnlockChimeId = (typeof UNLOCK_CHIME_IDS)[number];

/**
 * The unlock's beats, in seconds from its start: the Dial's 23 ticks light clockwise over
 * the sweep, and the disc's one overshoot peaks on the hero beat, where the chime lands.
 */
export const UNLOCK_SWEEP_S = 0.44;
export const UNLOCK_HERO_S = 0.55;
/** The ticks round a Dial after the pivot. */
export const UNLOCK_TICKS = 23;

/** One struck sine of a chime: `at` is from the hero beat, so the main hit is at 0. */
export type ChimeStrike = {
	hz: number;
	seconds: number;
	gain: number;
	at: number;
};

const strike = (
	hz: number,
	seconds: number,
	gain: number,
	at = 0,
): ChimeStrike => ({ hz, seconds, gain, at });

/** The chimes made of plain sines, as tuned in the Sound lab. Set blips are the Set's own. */
export const UNLOCK_CHIMES: Record<
	Exclude<UnlockChimeId, "blips">,
	readonly ChimeStrike[]
> = {
	// Two sines a fifth apart.
	fifth: [strike(880, 0.6, 0.07), strike(1318.5, 0.6, 0.06, 0.07)],
	// One struck note with inharmonic partials and a longer ring.
	bell: [
		strike(1046.5, 1.2, 0.07),
		strike(1046.5 * 2.76, 0.5, 0.025),
		strike(1046.5 * 5.4, 0.18, 0.012),
	],
	// A quick rising arpeggio, its last note on the beat.
	three: [
		strike(659.25, 0.18, 0.05, -0.09),
		strike(880, 0.18, 0.05, -0.045),
		strike(1318.5, 0.7, 0.07),
	],
};

/** Set blips: two of the Set's blips a fifth apart, louder than a tick. */
export const UNLOCK_BLIPS = { hz: [880, 1318.5], gapSeconds: 0.07, gain: 1.6 };

/** The sweep's ticks rise from the first pitch to the second, quieter than a Word Tick. */
export const SWEEP_HZ = [660, 880] as const;
export const SWEEP_GAIN = 0.45;
