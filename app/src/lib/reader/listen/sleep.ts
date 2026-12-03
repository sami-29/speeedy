import { comparePositions, type Position } from "@speeedy/contracts";
import type { Engine, Frame } from "@speeedy/engine";
import type {
	AudioContextLike,
	AudioNodeLike,
	GainNodeLike,
} from "../../audio/system.ts";
import type { VoiceAudio } from "../../voice/kokoro-speaker.ts";

/** The timed choices, in minutes. */
export const SLEEP_MINUTES = [15, 30, 45, 60] as const;

/** How long the voice takes to fade to silence before the timer stops it. */
export const SLEEP_FADE_S = 10;

export type SleepChoice = "off" | (typeof SLEEP_MINUTES)[number] | "chapter";

/** A fade over the voices that play through Web Audio: the browser's own cannot be faded. */
export type VoiceFade = {
	/** The AudioSystem, with the fade between the voices and its voice bus. */
	readonly audio: VoiceAudio;
	/** Fade the voices to silence over `seconds`. */
	fadeOut(seconds: number): void;
	/** Full voice again, at once. */
	restore(): void;
};

/**
 * A gain stage of Listen's own in front of the voice bus, so a fade never touches the
 * reader's voice volume. It is made when a voice first asks where to play.
 */
export function createVoiceFade(audio: VoiceAudio): VoiceFade {
	let stage:
		| { context: AudioContextLike; bus: AudioNodeLike; node: GainNodeLike }
		| undefined;
	let faded = false;

	const current = () => {
		const context = audio.context;
		const bus = audio.buses?.voice;
		if (!context || !bus) return undefined;
		if (stage?.bus !== bus) {
			const node = context.createGain();
			node.connect(bus);
			stage = { context, bus, node };
		}
		return stage;
	};

	return {
		audio: {
			get context() {
				return audio.context;
			},
			get buses() {
				const found = current();
				return found ? { voice: found.node } : undefined;
			},
			unlock: () => audio.unlock(),
			setVoiceActive: (active) => audio.setVoiceActive(active),
		},
		fadeOut(seconds) {
			const found = current();
			if (!found) return;
			const { gain } = found.node;
			const now = found.context.currentTime;
			const from = gain.value;
			gain.cancelScheduledValues(now);
			gain.setValueAtTime(from, now);
			gain.linearRampToValueAtTime(0, now + seconds);
			faded = true;
		},
		restore() {
			if (!faded || !stage) return;
			faded = false;
			const now = stage.context.currentTime;
			stage.node.gain.cancelScheduledValues(now);
			stage.node.gain.setValueAtTime(1, now);
		},
	};
}

export type SleepTimerOptions = {
	engine: Engine;
	/** Where the chapters start (see `findChapters`). */
	chapters: readonly Position[];
	fade: Pick<VoiceFade, "fadeOut" | "restore">;
};

export type SleepTimer = {
	readonly choice: SleepChoice;
	/** Whole minutes until a timed choice stops the voice, rounded up. Null otherwise. */
	readonly minutesLeft: number | null;
	/** Start the timer afresh with `choice`, or turn it off. */
	set(choice: SleepChoice): void;
	/** Called when the choice or the minutes left change. */
	subscribe(listener: () => void): () => void;
	dispose(): void;
};

const MINUTE_MS = 60_000;
const FADE_MS = SLEEP_FADE_S * 1000;
/** How fast a voice reads before it has been heard long enough to tell, in words a minute. */
const USUAL_VOICE_WPM = 170;
/** How long a voice is heard before its own pace is trusted. */
const PACE_AFTER_MS = 2000;

/** The first Frame at or after `position`, if there is one. */
function frameFrom(
	frames: readonly Frame[],
	position: Position,
): Frame | undefined {
	let low = 0;
	let high = frames.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (comparePositions((frames[middle] as Frame).position, position) < 0) {
			low = middle + 1;
		} else {
			high = middle;
		}
	}
	return frames[low];
}

/**
 * Listen's sleep timer. A timed choice runs on the wall clock from when it is made, playing
 * or paused; "end of chapter" stops where the chapter the reader is in ends, wherever a seek
 * takes them. Either way the voice fades over the last `SLEEP_FADE_S` seconds, then the
 * Engine pauses on the word it is on, which saves the Position like any pause, and the
 * timer is off again.
 *
 * A hidden page can hold timers back, so each word shown checks the time too. How long a
 * chapter still takes is not known, since the voice sets the pace: it is worked out from how
 * fast the voice has been going.
 */
export function createSleepTimer(options: SleepTimerOptions): SleepTimer {
	const { engine, chapters, fade } = options;
	let choice: SleepChoice = "off";
	let minutesLeft: number | null = null;
	/** When a timed choice stops the voice, in epoch milliseconds. */
	let deadline: number | undefined;
	/** Where the chapter ends: the next one's start, or null for the end of the text. */
	let chapterEnd: Position | null = null;
	/** When and where on the Timeline the voice was last started, to tell its pace. */
	let heardFrom: { at: number; startMs: number } | undefined;
	let fading = false;
	let wake: ReturnType<typeof setTimeout> | undefined;
	const subscribers = new Set<() => void>();

	const notify = () => {
		for (const subscriber of [...subscribers]) subscriber();
	};

	const restore = () => {
		fading = false;
		fade.restore();
	};

	const fadeOver = (ms: number) => {
		if (fading) return;
		fading = true;
		fade.fadeOut(ms / 1000);
	};

	const reset = () => {
		clearTimeout(wake);
		choice = "off";
		minutesLeft = null;
		deadline = undefined;
		heardFrom = undefined;
		restore();
	};

	const stop = () => {
		// Pause first, so the voice is gone before it is back at full.
		engine.pause();
		reset();
		notify();
	};

	/** Where a timed choice stands now: fade, stop, or sleep until the next change. */
	const check = () => {
		if (deadline === undefined) return;
		clearTimeout(wake);
		const left = deadline - Date.now();
		if (left <= 0) {
			stop();
			return;
		}
		if (left <= FADE_MS) fadeOver(left);
		const minutes = Math.ceil(left / MINUTE_MS);
		const nextMinute = left - (minutes - 1) * MINUTE_MS;
		wake = setTimeout(
			check,
			left > FADE_MS ? Math.min(left - FADE_MS, nextMinute) : left,
		);
		if (minutes !== minutesLeft) {
			minutesLeft = minutes;
			notify();
		}
	};

	const aimAtChapterEnd = () => {
		const at = engine.position;
		chapterEnd =
			(at && chapters.find((start) => comparePositions(start, at) > 0)) ?? null;
		heardFrom = undefined;
		restore();
	};

	/** A word of the chapter came up: stop at its end, and fade as that comes near. */
	const onChapterWord = (frame: Frame) => {
		if (chapterEnd && comparePositions(frame.position, chapterEnd) >= 0) {
			stop();
			return;
		}
		const now = Date.now();
		heardFrom ??= { at: now, startMs: frame.startMs };
		const spent = now - heardFrom.at;
		const covered = frame.startMs - heardFrom.startMs;
		/** Real milliseconds for each millisecond of the Timeline. */
		const pace =
			spent >= PACE_AFTER_MS && covered > 0
				? spent / covered
				: engine.timelineWpm / USUAL_VOICE_WPM;
		const timeline = engine.timeline;
		const endMs =
			(chapterEnd && frameFrom(timeline.frames, chapterEnd)?.startMs) ??
			timeline.totalMs;
		const left = (endMs - frame.startMs) * pace;
		if (left <= FADE_MS) fadeOver(left);
	};

	const stops = [
		engine.on("play", () => {
			heardFrom = undefined;
		}),
		engine.on("pause", () => {
			// A chapter stands still while paused, so the fade starts again with the voice.
			if (choice === "chapter") restore();
		}),
		engine.on("seek", () => {
			if (choice === "chapter") aimAtChapterEnd();
		}),
		engine.on("frameShown", ({ frame }) => {
			if (!engine.playing) return;
			if (choice === "chapter") onChapterWord(frame);
			else check();
		}),
		engine.on("end", () => {
			if (choice !== "chapter") return;
			reset();
			notify();
		}),
	];

	return {
		get choice() {
			return choice;
		},
		get minutesLeft() {
			return minutesLeft;
		},
		set(next) {
			reset();
			choice = next;
			if (next === "chapter") {
				aimAtChapterEnd();
				const frame = engine.frame;
				if (engine.playing && frame) onChapterWord(frame);
			} else if (next !== "off") {
				deadline = Date.now() + next * MINUTE_MS;
				check();
			}
			notify();
		},
		subscribe(listener) {
			subscribers.add(listener);
			return () => {
				subscribers.delete(listener);
			};
		},
		dispose() {
			reset();
			for (const off of stops) off();
			subscribers.clear();
		},
	};
}
