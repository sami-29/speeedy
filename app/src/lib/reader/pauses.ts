import type { Position } from "@speeedy/contracts";
import type { Engine } from "@speeedy/engine";
import { resumeIndex } from "./resume.ts";

export type PauseTracker = {
	/** The reader moved the Cursor since playback last stopped. */
	readonly moved: boolean;
	/**
	 * Move the Cursor for the reader without it counting as the reader moving: Sync brought a
	 * later Position. The pause then counts from `at`, the time that Position was saved.
	 */
	moveTo(position: Position, at: number): void;
	/**
	 * Run the rule for where to start (`resumeIndex`), once, just before playback starts again
	 * or its countdown begins. Moves the Cursor when it should, and says whether it did.
	 */
	beforePlay(options: { enabled: boolean; training: boolean }): boolean;
	dispose(): void;
};

/**
 * Follows one reading's pauses: when playback stopped, and whether the reader moved since.
 * Made once the Cursor is on the Position the text opened at, so that opening is not a move.
 * `stoppedAt` is the time of that saved Position, or null when there is none.
 */
export function trackPauses({
	engine,
	now,
	stoppedAt: opened,
}: {
	engine: Engine;
	now: () => number;
	stoppedAt: number | null;
}): PauseTracker {
	let stoppedAt = opened;
	let moved = false;
	// Set while this tracker moves the Cursor itself, so its own seek is not the reader's.
	let moving = false;

	const seekQuietly = (position: Position) => {
		moving = true;
		try {
			engine.seek(position);
		} finally {
			moving = false;
		}
	};

	const stops = [
		engine.on("play", () => {
			stoppedAt = null;
			moved = false;
		}),
		engine.on("pause", () => {
			stoppedAt = now();
			moved = false;
		}),
		// Play after the end starts the text over: there is no sentence to go back to.
		engine.on("end", () => {
			stoppedAt = null;
			moved = false;
		}),
		engine.on("seek", () => {
			if (!moving && !engine.playing) moved = true;
		}),
	];

	return {
		get moved() {
			return moved;
		},
		moveTo(position, at) {
			const here = engine.position;
			if (here?.block !== position.block || here.offset !== position.offset) {
				seekQuietly(position);
			}
			stoppedAt = at;
			// The place is Sync's now, not one the reader chose.
			moved = false;
		},
		beforePlay({ enabled, training }) {
			if (engine.playing) return false;
			const target = resumeIndex({
				frames: engine.timeline.frames,
				index: engine.index,
				stoppedAt,
				now: now(),
				moved,
				training,
				enabled,
			});
			const frame =
				target === null ? undefined : engine.timeline.frames[target];
			if (!frame) return false;
			seekQuietly(frame.position);
			// Once: a countdown cancelled and started again does not go back a second time.
			stoppedAt = null;
			return true;
		},
		dispose() {
			for (const stop of stops) stop();
		},
	};
}
