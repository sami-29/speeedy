import {
	blockText,
	clampPosition,
	comparePositions,
	type Document,
	isPosition,
	type Position,
} from "@speeedy/contracts";
import { type Frame, sentenceBounds } from "@speeedy/engine";

/** A Note is plain text on a Highlight, up to 5,000 characters (spec Part 4). */
export const NOTE_MAX_LENGTH = 5_000;

/** A half-open passage `[start, end)` in a Document, in UTF-16 code unit Positions. */
export type HighlightRange = {
	start: Position;
	end: Position;
};

/**
 * A passage a reader has marked in one text in their Library, from one Position to another.
 * Kept under the document's `contentHash` so it survives Sync re-keys. `note` is plain text
 * ready for #176.
 */
export type Highlight = {
	id: string;
	contentHash: string;
	start: Position;
	end: Position;
	createdAt: number;
	updatedAt: number;
	note?: string;
};

/** A single block's portion of a Highlight, for Pacer rendering. */
export type BlockHighlight = {
	id: string;
	start: number;
	end: number;
	/** True on the first slice of the Highlight (starts the passage). */
	isStart: boolean;
	/** True on the last slice of the Highlight (ends the passage). */
	isEnd: boolean;
};

const graphemeSegmenter = new Intl.Segmenter(undefined, {
	granularity: "grapheme",
});

const isWhitespace = (char: string | undefined): boolean =>
	char !== undefined && /\s/u.test(char);

/**
 * Snap `offset` to a grapheme boundary in `text`, expanding outward (`side: "start"` moves
 * left to the grapheme's start; `side: "end"` moves right to the grapheme's end). Operates
 * on the local non-whitespace run around `offset` so it stays fast on very long blocks.
 */
function snapGrapheme(
	text: string,
	offset: number,
	side: "start" | "end",
): number {
	const clamped = Math.min(Math.max(offset, 0), text.length);
	if (clamped === 0 || clamped === text.length) return clamped;
	let runStart = clamped;
	while (runStart > 0 && !isWhitespace(text[runStart - 1])) runStart--;
	let runEnd = clamped;
	while (runEnd < text.length && !isWhitespace(text[runEnd])) runEnd++;
	if (runStart === runEnd) return clamped;
	const local = clamped - runStart;
	for (const seg of graphemeSegmenter.segment(text.slice(runStart, runEnd))) {
		const end = seg.index + seg.segment.length;
		if (local === seg.index) return runStart + local;
		if (local > seg.index && local < end) {
			return runStart + (side === "start" ? seg.index : end);
		}
	}
	return clamped;
}

/**
 * Normalize a Highlight range against `doc`: order endpoints, clamp to valid Positions,
 * snap off split surrogate pairs / grapheme clusters, and trim surrounding whitespace.
 * Returns `null` when nothing non-whitespace remains.
 */
export function normalizeRange(
	doc: Document,
	range: HighlightRange,
): HighlightRange | null {
	if (doc.blocks.length === 0) return null;
	const ordered =
		comparePositions(range.start, range.end) <= 0
			? range
			: { start: range.end, end: range.start };
	const start = clampPosition(ordered.start, doc);
	const end = clampPosition(ordered.end, doc);

	const startBlock = doc.blocks[start.block];
	const endBlock = doc.blocks[end.block];
	if (!startBlock || !endBlock) return null;
	start.offset = snapGrapheme(blockText(startBlock), start.offset, "start");
	end.offset = snapGrapheme(blockText(endBlock), end.offset, "end");

	// Trim leading whitespace, advancing across empty/whitespace-only blocks.
	while (comparePositions(start, end) < 0) {
		const block = doc.blocks[start.block];
		if (!block) break;
		const text = blockText(block);
		const limit = start.block === end.block ? end.offset : text.length;
		while (start.offset < limit && isWhitespace(text[start.offset])) {
			start.offset++;
		}
		if (start.offset < limit || start.block === end.block) break;
		start.block++;
		start.offset = 0;
	}

	// Trim trailing whitespace, retreating across empty/whitespace-only blocks.
	while (comparePositions(start, end) < 0) {
		const block = doc.blocks[end.block];
		if (!block) break;
		const text = blockText(block);
		const floor = end.block === start.block ? start.offset : 0;
		while (end.offset > floor && isWhitespace(text[end.offset - 1])) {
			end.offset--;
		}
		if (end.offset > floor || end.block === start.block) break;
		end.block--;
		const previous = doc.blocks[end.block];
		end.offset = previous ? blockText(previous).length : 0;
	}

	if (comparePositions(start, end) >= 0) return null;
	return { start, end };
}

/** The Position range covering the sentence of `frames[index]`, or null on an empty Timeline. */
export function sentenceRange(
	frames: readonly Frame[],
	index: number,
): HighlightRange | null {
	if (frames.length === 0) return null;
	const { from, to } = sentenceBounds(frames, index);
	const first = frames[from];
	const last = frames[to];
	if (!first || !last) return null;
	return {
		start: { block: first.position.block, offset: first.position.offset },
		end: { block: last.end.block, offset: last.end.offset },
	};
}

/** The exact passage text covered by `range` in `doc`. */
export function extractHighlightText(
	doc: Document,
	range: HighlightRange,
): string {
	if (doc.blocks.length === 0) return "";
	const start = clampPosition(range.start, doc);
	const end = clampPosition(range.end, doc);
	if (comparePositions(start, end) >= 0) return "";
	if (start.block === end.block) {
		const block = doc.blocks[start.block];
		return block ? blockText(block).slice(start.offset, end.offset) : "";
	}
	const parts: string[] = [];
	for (let i = start.block; i <= end.block; i++) {
		const block = doc.blocks[i];
		if (!block) continue;
		const text = blockText(block);
		const from = i === start.block ? start.offset : 0;
		const to = i === end.block ? end.offset : text.length;
		parts.push(text.slice(from, to));
	}
	return parts.join("\n\n");
}

/** True when `a` and `b` share at least one character (strict overlap, never mere adjacency). */
export function rangesOverlap(a: HighlightRange, b: HighlightRange): boolean {
	return (
		comparePositions(a.start, b.end) < 0 && comparePositions(b.start, a.end) < 0
	);
}

/** Sort Highlights in reading order. */
export function sortHighlights(highlights: readonly Highlight[]): Highlight[] {
	return [...highlights].sort(
		(a, b) =>
			comparePositions(a.start, b.start) ||
			comparePositions(a.end, b.end) ||
			a.createdAt - b.createdAt ||
			a.id.localeCompare(b.id),
	);
}

/** The first Highlight overlapping `range`, if any. */
export function highlightAt(
	highlights: readonly Highlight[],
	range: HighlightRange,
): Highlight | undefined {
	return highlights.find((each) => rangesOverlap(each, range));
}

function minPosition(first: Position, rest: readonly Position[]): Position {
	let best = first;
	for (const next of rest) {
		if (comparePositions(next, best) < 0) best = next;
	}
	return { block: best.block, offset: best.offset };
}

function maxPosition(first: Position, rest: readonly Position[]): Position {
	let best = first;
	for (const next of rest) {
		if (comparePositions(next, best) > 0) best = next;
	}
	return { block: best.block, offset: best.offset };
}

function joinNotes(notes: readonly (string | undefined)[]): string | undefined {
	const kept = notes
		.map((note) => note?.trim() ?? "")
		.filter((note) => note.length > 0);
	return kept.length > 0 ? kept.join("\n\n") : undefined;
}

export type MergeHighlightInput = {
	contentHash: string;
	range: HighlightRange;
	now: number;
	newId: () => string;
	note?: string;
};

export type MergeHighlightResult = {
	highlight: Highlight;
	/** IDs of existing Highlights absorbed into `highlight` that must be deleted. */
	removedIds: string[];
	/** False when the new range was already completely covered with no note change. */
	changed: boolean;
	/** True when at least one existing Highlight was expanded or joined. */
	merged: boolean;
	/** The document's full sorted Highlight list after the operation. */
	list: Highlight[];
};

/**
 * Add `input.range` to `existing`, joining any overlapping Highlights into one continuous
 * Highlight and preserving/joining their Notes in document order.
 */
export function mergeHighlight(
	existing: readonly Highlight[],
	input: MergeHighlightInput,
): MergeHighlightResult {
	const sorted = sortHighlights(existing);
	const overlapping = sorted.filter((each) => rangesOverlap(each, input.range));
	const untouched = sorted.filter((each) => !rangesOverlap(each, input.range));

	if (overlapping.length === 0) {
		const note = joinNotes([input.note]);
		const created: Highlight = {
			id: input.newId(),
			contentHash: input.contentHash,
			start: { ...input.range.start },
			end: { ...input.range.end },
			createdAt: input.now,
			updatedAt: input.now,
			...(note !== undefined ? { note } : {}),
		};
		return {
			highlight: created,
			removedIds: [],
			changed: true,
			merged: false,
			list: sortHighlights([...untouched, created]),
		};
	}

	const first = overlapping[0];
	if (!first) {
		throw new Error("unreachable: overlapping is non-empty");
	}
	const start = minPosition(
		input.range.start,
		overlapping.map((each) => each.start),
	);
	const end = maxPosition(
		input.range.end,
		overlapping.map((each) => each.end),
	);
	const note = joinNotes([...overlapping.map((each) => each.note), input.note]);

	if (
		overlapping.length === 1 &&
		comparePositions(first.start, start) === 0 &&
		comparePositions(first.end, end) === 0 &&
		first.note === note
	) {
		return {
			highlight: first,
			removedIds: [],
			changed: false,
			merged: false,
			list: sorted,
		};
	}

	const joined: Highlight = {
		id: first.id,
		contentHash: first.contentHash,
		start,
		end,
		createdAt: first.createdAt,
		updatedAt: input.now,
		...(note !== undefined ? { note } : {}),
	};
	return {
		highlight: joined,
		removedIds: overlapping.slice(1).map((each) => each.id),
		changed: true,
		merged: true,
		list: sortHighlights([...untouched, joined]),
	};
}

/** Project document Highlights onto the UTF-16 slices touching `blockIndex`. */
export function slicesForBlock(
	doc: Document,
	blockIndex: number,
	highlights: readonly Highlight[],
): BlockHighlight[] {
	const block = doc.blocks[blockIndex];
	if (!block) return [];
	const length = blockText(block).length;
	if (length === 0) return [];
	const slices: BlockHighlight[] = [];
	for (const each of highlights) {
		if (each.end.block < blockIndex || each.start.block > blockIndex) continue;
		const start =
			each.start.block === blockIndex
				? Math.min(Math.max(each.start.offset, 0), length)
				: 0;
		const end =
			each.end.block === blockIndex
				? Math.min(Math.max(each.end.offset, 0), length)
				: length;
		if (start >= end) continue;
		slices.push({
			id: each.id,
			start,
			end,
			isStart: each.start.block === blockIndex,
			isEnd: each.end.block === blockIndex,
		});
	}
	return slices.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Runtime validation of a stored Highlight record; damaged records are skipped. */
export function isHighlight(value: unknown): value is Highlight {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const record = value as Record<string, unknown>;
	return (
		typeof record.id === "string" &&
		record.id.length > 0 &&
		typeof record.contentHash === "string" &&
		record.contentHash.length > 0 &&
		isPosition(record.start) &&
		isPosition(record.end) &&
		comparePositions(record.start, record.end) < 0 &&
		typeof record.createdAt === "number" &&
		Number.isFinite(record.createdAt) &&
		typeof record.updatedAt === "number" &&
		Number.isFinite(record.updatedAt) &&
		(record.note === undefined || typeof record.note === "string")
	);
}
