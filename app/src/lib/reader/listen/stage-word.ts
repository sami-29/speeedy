import { blockText, type Document } from "@speeedy/contracts";
import { type Frame, frameAtPosition } from "@speeedy/engine";
import type { PausedPlace } from "../paused.ts";
import type { StageFrame } from "../WordStage.svelte";
import type { Highlight } from "./listener.ts";

/** The word on the stage, and where it sits in the text, for the paused sentence. */
export type StageWord = StageFrame & { place: PausedPlace };

/** The first word of a Frame: a chunk's first, or the whole Frame where no space splits it. */
function firstWord(text: string, frame: Frame): { from: number; to: number } {
	const end = Math.min(frame.end.offset, text.length);
	let from = frame.position.offset;
	while (from < end && /\s/u.test(text[from] ?? "")) from++;
	let to = from;
	while (to < end && !/\s/u.test(text[to] ?? "")) to++;
	return { from, to };
}

/**
 * What the One-word view shows. A word the voice reported is the text's own word the
 * Listener's highlight marks, so a number read out as words or a word said twice still
 * shows as written. Until the voice reports one, or when it only reports sentences, it is
 * the word at the Cursor, which only the Listener moves. Never worked out from time.
 * Always one word: words per flash do not apply here.
 */
export function stageWord(
	doc: Document,
	frames: readonly Frame[],
	highlight: Highlight | undefined,
	cursor: number,
): StageWord | null {
	if (frames.length === 0) return null;
	if (highlight?.kind === "word") {
		const block = doc.blocks[highlight.block];
		if (!block) return null;
		const text = blockText(block).slice(highlight.from, highlight.to);
		if (text.trim() === "") return null;
		const index = frameAtPosition(frames, {
			block: highlight.block,
			offset: highlight.from,
		});
		const frame = frames[index] as Frame;
		return {
			text,
			words: 1,
			context: frame.context,
			place: { block: highlight.block, from: highlight.from, to: highlight.to },
		};
	}
	const frame = frames[Math.min(Math.max(cursor, 0), frames.length - 1)];
	if (!frame) return null;
	const block = doc.blocks[frame.position.block];
	if (!block) return null;
	const source = blockText(block);
	const { from, to } = firstWord(source, frame);
	const text = source.slice(from, to);
	if (text.trim() === "") return null;
	return {
		text,
		words: 1,
		context: frame.context,
		place: { block: frame.position.block, from, to },
	};
}
