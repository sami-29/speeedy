import {
	AI_MAX_TEXT_CHARS,
	blockText,
	comparePositions,
	type Document,
	isReminder,
	type Position,
} from "@speeedy/contracts";
import type { DocumentMeta } from "../library/store.ts";
import { type Chapter, chapterAt } from "../reader/navigation.ts";
import type { AiCache } from "./cache.ts";
import { wordTailStart } from "./passage-text.ts";

const MIN_WORDS = 500;
const MAX_WORDS = 6000;

export function awayLongEnough(
	meta: Pick<DocumentMeta, "lastReadAt" | "positionChangedAt">,
	now: number,
) {
	const last = Math.max(meta.lastReadAt ?? 0, meta.positionChangedAt);
	return last > 0 && now - last >= 48 * 60 * 60 * 1000;
}

type Book = Pick<Document, "blocks">;

/**
 * The place a reminder ends at: the earlier of where the reader is now and the place saved
 * when the document opened. A move back, by Sync or by the reader, is followed; a move
 * forward is not, so nothing past where they stopped is ever sent.
 */
export function catchUpPlace(
	present: Position | undefined,
	saved: Position,
): Position {
	return present && comparePositions(present, saved) < 0 ? present : saved;
}

/** Walk backwards. Even the first block yielded ends strictly before the saved offset. */
function* before(
	doc: Book,
	at: Position,
	first: Position = { block: 0, offset: 0 },
) {
	if (
		!Number.isInteger(at.block) ||
		!Number.isInteger(at.offset) ||
		at.offset < 0
	)
		return;
	const current = doc.blocks[at.block];
	if (!current || at.offset > blockText(current).length) return;
	for (let i = at.block; i >= first.block; i--) {
		const block = doc.blocks[i];
		if (!block) return;
		const text = blockText(block);
		const prefix = text
			.slice(
				i === first.block ? first.offset : 0,
				i === at.block ? at.offset : undefined,
			)
			.replace(/[\ud800-\udbff]$/u, "")
			.trim();
		if (prefix) yield prefix;
	}
}

/** Count across chapter boundaries, stopping as soon as the link is earned. */
function enoughBefore(doc: Book, at: Position) {
	const words = new Intl.Segmenter("en", { granularity: "word" });
	let count = 0;
	for (const block of before(doc, at)) {
		for (const part of words.segment(block))
			if (part.isWordLike && ++count === MIN_WORDS) return true;
	}
	return false;
}

export function catchUpPassage(
	doc: Book,
	chapters: readonly Chapter[],
	at: Position,
): string | undefined {
	if (!enoughBefore(doc, at)) return;
	const first = chapters[chapterAt(chapters, at) - 1]?.position;
	const parts: string[] = [];
	let left = AI_MAX_TEXT_CHARS;
	for (const block of before(doc, at, first)) {
		if (block.length > left) {
			// Too long to keep whole: its end, from a whole word, and nothing before it.
			const tail = block.slice(wordTailStart(block, left));
			if (tail) parts.push(tail);
			break;
		}
		parts.push(block);
		left -= block.length + 2;
		if (left <= 0) break;
	}
	const text = parts.reverse().join("\n\n").trim();
	const words = new Intl.Segmenter("en", { granularity: "word" });
	const starts: number[] = [];
	for (const part of words.segment(text))
		if (part.isWordLike) starts.push(part.index);
	if (!starts.length) return;
	return starts.length > MAX_WORDS
		? text.slice(starts[starts.length - MAX_WORDS])
		: text;
}

// Exact matches only. A later reminder could spoil the story, and an earlier one may
// describe a different chapter. Keep only the answer, never a second copy of the passage.
const key = (hash: string, at: Position) =>
	`reminder:${hash}:${at.block}:${at.offset}`;
export async function savedReminder(
	cache: AiCache,
	contentHash: string,
	at: Position,
) {
	const item = await cache.get(key(contentHash, at));
	if (item?.kind !== "reminder" || item.contentHash !== contentHash) return;
	const text = item.data;
	return typeof text === "string" &&
		text.length <= 1500 &&
		isReminder(text, text)
		? text
		: undefined;
}
export async function saveReminder(
	cache: AiCache,
	contentHash: string,
	at: Position,
	text: string,
) {
	return cache.put({
		id: key(contentHash, at),
		kind: "reminder",
		contentHash,
		savedAt: Date.now(),
		data: text,
	});
}
