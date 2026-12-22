/**
 * How far the pointer must travel, in CSS pixels, to count as the reader moving it rather
 * than the desk vibrating.
 */
export const POINTER_WAKE_DISTANCE = 3;

/** A point on the page, in CSS pixels. */
export type PointerPoint = { x: number; y: number };

/**
 * Whether a pointer move should wake the playback chrome: more than 3px from the last point
 * on either axis. The first move has no last point to measure from, so it only sets the
 * place for the next one and never wakes the chrome on its own.
 */
export function pointerWakes(
	previous: PointerPoint | undefined,
	next: PointerPoint,
): boolean {
	if (!previous) return false;
	return (
		Math.abs(next.x - previous.x) > POINTER_WAKE_DISTANCE ||
		Math.abs(next.y - previous.y) > POINTER_WAKE_DISTANCE
	);
}
