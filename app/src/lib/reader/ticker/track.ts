import type { Frame } from "@speeedy/engine";

/** A stretch of one block's Frames that is laid out as one piece: `[start, end)`. */
export type Run = { start: number; end: number };

/** Where each word of a run begins, along the reading direction from the run's start. */
export type RunLayout = { starts: readonly number[]; width: number };

/** A run and the distance of its start from the current run's start. */
export type PlacedRun = { run: Run; at: number };

export type TrackView = {
	/** How far along the strip the reading point is, from the current run's start. */
	x: number;
	runs: readonly PlacedRun[];
};

export type Track = {
	place(index: number, progress: number): TrackView;
};

export type TrackOptions = {
	frames: readonly Frame[];
	measure: (run: Run) => RunLayout;
	behind: number;
	ahead: number;
};

export function runAt(_frames: readonly Frame[], _index: number): Run {
	return { start: 0, end: 0 };
}

export function createTrack(_options: TrackOptions): Track {
	return { place: () => ({ x: 0, runs: [] }) };
}
