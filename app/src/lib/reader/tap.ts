import type { Position } from "@speeedy/contracts";

type CaretPage = Document & {
	caretPositionFromPoint?: (
		x: number,
		y: number,
	) => { offsetNode: Node; offset: number } | null;
};

/** The text node and the offset in it under a point on the page, if there is text there. */
function caretAt(page: CaretPage, x: number, y: number) {
	const caret = page.caretPositionFromPoint?.(x, y);
	if (caret) return { node: caret.offsetNode, offset: caret.offset };
	const range = page.caretRangeFromPoint?.(x, y);
	if (range) return { node: range.startContainer, offset: range.startOffset };
	return null;
}

/**
 * The Position under a tap on text drawn by the Pacer renderer, inside `within`: the block
 * an element marks with `data-block`, and the character offset in that block's text. Null
 * off the text. The Engine's seek takes the reader to the Frame holding it.
 */
export function positionAt(
	page: Document,
	within: Element,
	x: number,
	y: number,
): Position | null {
	const found = caretAt(page as CaretPage, x, y);
	if (!found || found.node.nodeType !== Node.TEXT_NODE) return null;
	const block = found.node.parentElement?.closest<HTMLElement>("[data-block]");
	if (!block || !within.contains(block)) return null;
	const walker = page.createTreeWalker(block, NodeFilter.SHOW_TEXT);
	let before = 0;
	while (walker.nextNode()) {
		const node = walker.currentNode;
		if (node === found.node) {
			return {
				block: Number(block.dataset.block),
				offset: before + found.offset,
			};
		}
		before += node.textContent?.length ?? 0;
	}
	return null;
}
