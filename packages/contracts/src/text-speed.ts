/**
 * A text's own speed (Text Speed) and the time it changed, as the app, the backup file and
 * the Worker all check them. One range, so a speed one of them keeps is never one another
 * refuses.
 */

/** The reading speed range, in words per minute. */
export const WPM_MIN = 100;
export const WPM_MAX = 1600;

/** The latest time a JavaScript Date can hold, in ms since the epoch. */
const LATEST_TIME = 8.64e15;

/** A speed the reader's controls can set: a whole number in the range. */
export const isTextSpeed = (value: unknown): value is number =>
	typeof value === "number" &&
	Number.isInteger(value) &&
	value >= WPM_MIN &&
	value <= WPM_MAX;

/**
 * When a Text Speed changed: whole milliseconds after the epoch. A text whose speed never
 * changed carries no time at all, so 0 is not one.
 */
export const isTextSpeedTime = (value: unknown): value is number =>
	Number.isSafeInteger(value) &&
	(value as number) >= 1 &&
	(value as number) <= LATEST_TIME;

/**
 * Whether a record's `wpm` and `wpmChangedAt` are a Text Speed: both left out (never set, or a
 * record from before Text Speeds), or a speed (null when cleared, so the text follows the
 * Usual Speed again) with the time it changed. One without the other is damage.
 */
export const isTextSpeedPair = (wpm: unknown, changedAt: unknown): boolean =>
	(wpm === undefined && changedAt === undefined) ||
	((wpm === null || isTextSpeed(wpm)) && isTextSpeedTime(changedAt));

/**
 * The time to stamp a speed change made at `now`: a whole millisecond the account takes, so a
 * clock with a fraction, at 0 or before, or past the last Date, never stops Sync.
 */
export const speedTimeAt = (now: number): number => {
	if (Number.isNaN(now)) return 1;
	return Math.min(LATEST_TIME, Math.max(1, Math.floor(now)));
};
