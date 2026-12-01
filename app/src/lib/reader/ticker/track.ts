import type { Frame } from "@speeedy/engine";

/**
 * Where everything sits on the Ticker's line, with no DOM in it. The line is cut into runs,
 * and a run is laid out and measured once: after that, moving along the line is arithmetic.
 */

/** A stretch of one block's Frames that is laid out as one piece: `[start, end)`. */
export type Run = { start: number; end: number };

/** Where each word of a run begins, along the reading direction from the run's start. */
export type RunLayout = { starts: readonly number[]; width: number };

/** A run and the distance of its start from the current run's start. */
export type PlacedRun = { run: Run; at: number };

export type TrackView = {
	/** How far along the line the reading point is, from the current run's start. */
	x: number;
	/** The runs to have on the page. The same list until the reading point leaves its run. */
	runs: readonly PlacedRun[];
};

export type Track = {
	/** Where the reading point is, `progress` of the way through Frame `index`. */
	place(index: number, progress: number): TrackView;
};

export type TrackOptions = {
	frames: readonly Frame[];
	/** Lay a run out and say where its words begin. Called once per run. */
	measure: (run: Run) => RunLayout;
	/** The distance kept laid out behind the current run, and ahead of it. */
	behind: number;
	ahead: number;
};

/** A long block is cut into runs of this many Frames, so no run is a very wide box. */
const RUN_FRAMES = 60;

/** The first Frame at or past `block`. Frames are in the order of their blocks. */
function firstOfBlock(frames: readonly Frame[], block: number): number {
	let low = 0;
	let high = frames.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if ((frames[middle] as Frame).position.block < block) low = middle + 1;
		else high = middle;
	}
	return low;
}

/** The run that holds Frame `index`: its block, or that much of a long one. */
export function runAt(frames: readonly Frame[], index: number): Run {
	const { block } = (frames[index] as Frame).position;
	const first = firstOfBlock(frames, block);
	const start = index - ((index - first) % RUN_FRAMES);
	const end = Math.min(start + RUN_FRAMES, firstOfBlock(frames, block + 1));
	return { start, end };
}

export function createTrack({
	frames,
	measure,
	behind,
	ahead,
}: TrackOptions): Track {
	const layouts = new Map<number, RunLayout>();
	const layoutOf = (run: Run) => {
		let layout = layouts.get(run.start);
		if (!layout) {
			layout = measure(run);
			layouts.set(run.start, layout);
		}
		return layout;
	};

	let current: Run | undefined;
	let runs: PlacedRun[] = [];
	/** Where the word after the current run begins, from the current run's start. */
	let following = 0;

	/** Make `run` the one distances count from, and lay out what the screen can show. */
	const enter = (run: Run) => {
		current = run;
		const { width } = layoutOf(run);
		runs = [{ run, at: 0 }];
		for (let at = 0, start = run.start; start > 0 && -at < behind; ) {
			const before = runAt(frames, start - 1);
			at -= layoutOf(before).width;
			start = before.start;
			runs.unshift({ run: before, at });
		}
		following = width;
		for (let at = width, end = run.end; end < frames.length; ) {
			const next = runAt(frames, end);
			const layout = layoutOf(next);
			if (end === run.end) following = at + (layout.starts[0] ?? 0);
			runs.push({ run: next, at });
			at += layout.width;
			end = next.end;
			if (at - width >= ahead) break;
		}
	};

	return {
		place(index, progress) {
			if (frames.length === 0) return { x: 0, runs };
			const at = Math.min(Math.max(index, 0), frames.length - 1);
			if (!current || at < current.start || at >= current.end) {
				enter(runAt(frames, at));
			}
			const run = current as Run;
			const { starts } = layoutOf(run);
			const from = starts[at - run.start] ?? 0;
			const to =
				at + 1 < run.end ? (starts[at + 1 - run.start] ?? 0) : following;
			return { x: from + (to - from) * progress, runs };
		},
	};
}
