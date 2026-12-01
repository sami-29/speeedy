import type { Document } from "@speeedy/contracts";
import { buildTimeline, type Frame } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	createTrack,
	type Run,
	type RunLayout,
	runAt,
} from "../src/lib/reader/ticker/track.ts";

const words = (count: number, prefix = "w") =>
	Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ");

function framesOf(...texts: string[]): Frame[] {
	const document: Document = {
		version: 1,
		blocks: texts.map((text) => ({ kind: "paragraph", text, spans: [] })),
	};
	return buildTimeline(document, { wpm: 300 }).frames;
}

/** Every word is 100 wide, and a run starts after a gap of 20. */
const layout = (run: Run): RunLayout => ({
	starts: Array.from({ length: run.end - run.start }, (_, i) => 20 + i * 100),
	width: 20 + (run.end - run.start) * 100,
});

function counted(frames: Frame[], behind = 300, ahead = 600) {
	const measured: Run[] = [];
	const track = createTrack({
		frames,
		behind,
		ahead,
		measure: (run) => {
			measured.push(run);
			return layout(run);
		},
	});
	return { track, measured };
}

describe("a run: the stretch of one block that is laid out together", () => {
	const frames = framesOf(words(3, "a"), words(150, "b"), words(2, "c"));

	it("is the whole block when the block is short", () => {
		expect(runAt(frames, 1)).toEqual({ start: 0, end: 3 });
		expect(runAt(frames, 154)).toEqual({ start: 153, end: 155 });
	});

	it("cuts a long block into runs of 60 Frames, none crossing into the next block", () => {
		expect(runAt(frames, 3)).toEqual({ start: 3, end: 63 });
		expect(runAt(frames, 62)).toEqual({ start: 3, end: 63 });
		expect(runAt(frames, 63)).toEqual({ start: 63, end: 123 });
		expect(runAt(frames, 152)).toEqual({ start: 123, end: 153 });
	});
});

describe("the strip", () => {
	it("puts the reading point on the current word, and sweeps to the next one", () => {
		const { track } = counted(framesOf(words(5)));
		expect(track.place(0, 0).x).toBe(20);
		expect(track.place(1, 0).x).toBe(120);
		expect(track.place(1, 0.25).x).toBe(145);
		expect(track.place(1, 1).x).toBe(220);
		// The last word is swept to its end.
		expect(track.place(4, 1).x).toBe(520);
	});

	it("moves on into the next block without a jump", () => {
		const { track } = counted(framesOf(words(2, "a"), words(2, "b")));
		const before = track.place(1, 1);
		const after = track.place(2, 0);
		// The same place on the strip: only the point the distances count from has moved.
		const blockB = (view: typeof before) =>
			view.runs.find((placed) => placed.run.start === 2)?.at ?? Number.NaN;
		expect(before.x - blockB(before)).toBe(20);
		expect(after.x - blockB(after)).toBe(20);
	});

	it("keeps laid out what the reading point can see, and no more", () => {
		const { track } = counted(
			framesOf(...Array.from({ length: 30 }, () => words(2))),
		);
		const view = track.place(40, 0);
		// Runs of 220: two behind cover 300, and four ahead cover the current run and 600.
		expect(view.runs.map((placed) => [placed.run.start, placed.at])).toEqual([
			[36, -440],
			[38, -220],
			[40, 0],
			[42, 220],
			[44, 440],
			[46, 660],
		]);
	});

	it("measures each run once, however many words it holds and however often it moves", () => {
		const frames = framesOf(words(100, "a"), words(100, "b"));
		const { track, measured } = counted(frames);
		for (let index = 0; index < frames.length; index++) {
			for (const progress of [0, 0.5, 1]) track.place(index, progress);
		}
		// Rewinding to the start lays nothing out again.
		track.place(0, 0);
		expect(measured.map((run) => run.start).sort((a, b) => a - b)).toEqual([
			0, 60, 100, 160,
		]);
	});

	it("gives the same list of runs until the reading point leaves its run", () => {
		const { track } = counted(framesOf(words(100)));
		const first = track.place(0, 0).runs;
		expect(track.place(30, 0.5).runs).toBe(first);
		expect(track.place(60, 0).runs).not.toBe(first);
	});

	it("has nothing to place for an empty Timeline", () => {
		const { track, measured } = counted([]);
		expect(track.place(0, 0)).toEqual({ x: 0, runs: [] });
		expect(measured).toEqual([]);
	});
});
