import {
	type BlockKind,
	blockText,
	comparePositions,
	type Document,
	type Position,
} from "@speeedy/contracts";
import { type Engine, type Frame, isSentenceEnd } from "@speeedy/engine";

/** Playing time since a stretch began, or since it was last checked, before a pause offers a check. */
export const OFFER_AFTER_MS = 3 * 60_000;
/** The most words a passage holds: the last of the stretch. */
export const MAX_PASSAGE_WORDS = 1_500;
/** The fewest words a passage needs for the finish screen to offer a check. */
export const FINISH_MIN_WORDS = 200;

/** What the tracker needs of the Engine: its events and its Frames. */
export type PassageEngine = Pick<
	Engine,
	"on" | "playing" | "position" | "timeline"
>;

/** The text just read: from a paragraph to the last word shown. */
export type Passage = {
	/** Where the first word is. "Read this part again" goes here. */
	start: Position;
	/** Just past the last word shown. */
	end: Position;
	/** How many words it holds, at most `MAX_PASSAGE_WORDS`. */
	words: number;
	/** How long the reader played since the stretch began or was last checked. */
	playedMs: number;
	/** The text block by block, as written, so a paragraph can be shown as one. */
	blocks: readonly { kind: BlockKind; text: string }[];
	/** The same text, blocks apart by a blank line. */
	text: string;
};

/** A passage the reader may check right now: on a pause, or on the finish screen. */
export type Offer = { kind: "pause" | "finish"; passage: Passage };

export type PassageTracker = {
	/** The offer to make now, or nothing: never while words play. */
	offer(): Offer | undefined;
	/** Whether the passage on offer has not been counted yet: true once per stretch. */
	countOffer(): boolean;
	/** The passage as it stands, whether or not it is time to offer it. */
	passage(): Passage | undefined;
	/** The reader opened a check: the 3 minutes start over, from where they are. */
	checked(): void;
	dispose(): void;
};

type Stretch = {
	start: Position;
	/** The furthest word shown. */
	reached: Position;
	/** Playing time before `playingSince`. */
	playedMs: number;
	/** Whether its offer has been counted. */
	counted: boolean;
};

/** Index of the last Frame that starts at or before `position`. */
function frameAt(frames: readonly Frame[], position: Position): number {
	let low = 0;
	let high = frames.length - 1;
	while (low < high) {
		const middle = (low + high + 1) >> 1;
		if (comparePositions((frames[middle] as Frame).position, position) <= 0) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}
	return low;
}

/**
 * Follows the reading Engine and keeps the stretch just read: the playing time, and how far
 * the words were shown. A jump to anywhere outside what was read starts a new stretch; going
 * back over it does not. It runs on the Engine's events alone, so every Reading Mode counts,
 * and keeps its own time (`now`, in milliseconds) so a test can hold a fake clock.
 */
export function createPassageTracker({
	engine,
	doc,
	now = () => performance.now(),
}: {
	engine: PassageEngine;
	doc: Document;
	now?: () => number;
}): PassageTracker {
	let stretch: Stretch | undefined;
	let playingSince: number | undefined;
	let ended = false;

	const playedMs = () =>
		(stretch?.playedMs ?? 0) +
		(playingSince === undefined ? 0 : now() - playingSince);

	const begin = (at: Position) => {
		stretch = { start: at, reached: at, playedMs: 0, counted: false };
		playingSince = engine.playing ? now() : undefined;
	};

	const inside = (at: Position) =>
		stretch !== undefined &&
		comparePositions(at, stretch.start) >= 0 &&
		comparePositions(at, stretch.reached) <= 0;

	const stopClock = () => {
		if (stretch && playingSince !== undefined) {
			stretch.playedMs += now() - playingSince;
		}
		playingSince = undefined;
	};

	const stops = [
		engine.on("play", ({ position }) => {
			if (ended || !inside(position)) {
				ended = false;
				begin(position);
			}
			playingSince = now();
		}),
		engine.on("frameShown", ({ position }) => {
			if (
				stretch &&
				playingSince !== undefined &&
				comparePositions(position, stretch.reached) > 0
			) {
				stretch.reached = position;
			}
		}),
		engine.on("seek", ({ position }) => {
			ended = false;
			if (stretch && !inside(position)) {
				stopClock();
				begin(position);
			}
		}),
		engine.on("pause", () => stopClock()),
		engine.on("end", () => {
			stopClock();
			ended = true;
			const last = engine.timeline.frames.at(-1);
			if (stretch && last) stretch.reached = last.position;
		}),
	];

	function passage(): Passage | undefined {
		const frames = engine.timeline.frames;
		if (!stretch || frames.length === 0) return undefined;
		const last = frameAt(frames, stretch.reached);
		const first = frameAt(frames, stretch.start);
		// The last words of the stretch, up to the limit.
		let from = last;
		let words = (frames[last] as Frame).words;
		while (from > first) {
			const more = (frames[from - 1] as Frame).words;
			if (words + more > MAX_PASSAGE_WORDS) break;
			words += more;
			from--;
		}
		const paragraphStart = (i: number) =>
			i === 0 ||
			(frames[i - 1] as Frame).position.block !==
				(frames[i] as Frame).position.block;
		const sentenceStart = (i: number) =>
			paragraphStart(i) || isSentenceEnd((frames[i - 1] as Frame).text);
		// It starts at a paragraph; inside one very long paragraph, at a sentence.
		let start = from;
		for (const wanted of [paragraphStart, sentenceStart]) {
			let found: number | undefined;
			for (let i = from; i <= last; i++) {
				if (wanted(i)) {
					found = i;
					break;
				}
			}
			if (found !== undefined) {
				start = found;
				break;
			}
		}
		let count = 0;
		for (let i = start; i <= last; i++) count += (frames[i] as Frame).words;
		const begins = (frames[start] as Frame).position;
		const ends = (frames[last] as Frame).end;
		const blocks: { kind: BlockKind; text: string }[] = [];
		for (let index = begins.block; index <= ends.block; index++) {
			const block = doc.blocks[index];
			if (!block || block.kind === "image-placeholder") continue;
			const text = blockText(block).slice(
				index === begins.block ? begins.offset : 0,
				index === ends.block ? ends.offset : undefined,
			);
			if (text.trim() !== "") blocks.push({ kind: block.kind, text });
		}
		return {
			start: begins,
			end: ends,
			words: count,
			playedMs: playedMs(),
			blocks,
			text: blocks.map((each) => each.text).join("\n\n"),
		};
	}

	function offer(): Offer | undefined {
		if (engine.playing) return undefined;
		const found = passage();
		if (!found) return undefined;
		if (ended) {
			return found.words >= FINISH_MIN_WORDS
				? { kind: "finish", passage: found }
				: undefined;
		}
		return playedMs() >= OFFER_AFTER_MS
			? { kind: "pause", passage: found }
			: undefined;
	}

	return {
		offer,
		countOffer() {
			if (!stretch || stretch.counted || !offer()) return false;
			stretch.counted = true;
			return true;
		},
		passage,
		checked() {
			if (!stretch) return;
			stopClock();
			ended = false;
			begin(engine.position ?? stretch.reached);
		},
		dispose() {
			for (const stop of stops) stop();
		},
	};
}
