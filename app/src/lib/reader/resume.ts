import { type Frame, sentenceBounds } from "@speeedy/engine";

/** A pause this long or longer, by the device's clock, starts reading again at the sentence. */
export const RESUME_AFTER_MS = 30_000;

/** The most words going back to the sentence start may repeat. */
export const RESUME_MAX_WORDS = 40;

export type ResumeInput = {
	/** The Timeline's Frames. */
	frames: readonly Frame[];
	/** The Cursor: the index of the Frame reading would start on. */
	index: number;
	/** When playback stopped, in ms since the epoch, or null when nothing says. */
	stoppedAt: number | null;
	now: number;
	/** The reader moved the Cursor during the pause. */
	moved: boolean;
	/** Training (a Lesson or a Drill): a result must stay fair, so nothing moves. */
	training: boolean;
	/** The reader's switch for this rule. */
	enabled: boolean;
};

/**
 * Where reading starts again after a pause: the index of the Frame to move to, or null to
 * start on the Cursor. After a pause of 30 seconds or more it is the start of the Cursor's
 * sentence, or 40 words back when the sentence has more before the Cursor (counting the words
 * in each Frame, so it can be a little under 40 when a Frame holds several). Nothing moves
 * with the switch off, in Training, after the reader moved, with no time stopped, when the
 * clock went backwards, or on a sentence start.
 */
export function resumeIndex(input: ResumeInput): number | null {
	const { frames, index, stoppedAt, now } = input;
	if (!input.enabled || input.training || input.moved) return null;
	if (stoppedAt === null || !Number.isFinite(stoppedAt) || stoppedAt <= 0) {
		return null;
	}
	if (!Number.isFinite(now)) return null;
	const waited = now - stoppedAt;
	if (waited < RESUME_AFTER_MS) return null;
	if (!Number.isInteger(index) || index < 0 || index >= frames.length) {
		return null;
	}
	const start = sentenceBounds(frames, index).from;
	let target = index;
	let counted = 0;
	while (target > start) {
		const words = (frames[target - 1] as Frame).words;
		if (counted + words > RESUME_MAX_WORDS) break;
		counted += words;
		target--;
	}
	return target < index ? target : null;
}
