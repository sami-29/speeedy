import type { Position, Document as SpeeedyDocument } from "@speeedy/contracts";
import { type HighlightRange, normalizeRange } from "#lib/highlights/model.ts";

/**
 * Resolve a DOM `(node, offset)` boundary inside a Pacer-rendered container `within` to a
 * Document `Position`. Handles both `Text` nodes and `Element` container boundaries (which
 * browsers produce when a drag ends between child nodes or across blocks).
 */
function positionForBoundary(
	page: Document,
	within: Element,
	node: Node,
	offset: number,
): Position | null {
	if (!within.contains(node)) return null;

	// When the boundary sits on an Element outside any `[data-block]` (e.g. `.text`), map the
	// child index to the adjacent `[data-block]`'s start or end.
	if (node.nodeType === Node.ELEMENT_NODE) {
		const el = node as Element;
		const ownBlock = el.closest<HTMLElement>("[data-block]");
		if (!ownBlock || !within.contains(ownBlock)) {
			const children = el.childNodes;
			if (offset < children.length) {
				const child = children[offset];
				const block =
					child instanceof Element
						? child.matches("[data-block]")
							? (child as HTMLElement)
							: child.querySelector<HTMLElement>("[data-block]")
						: null;
				if (block && within.contains(block)) {
					return { block: Number(block.dataset.block), offset: 0 };
				}
			}
			if (offset > 0) {
				const prev = children[offset - 1];
				const blocks =
					prev instanceof Element
						? prev.matches("[data-block]")
							? [prev as HTMLElement]
							: [...prev.querySelectorAll<HTMLElement>("[data-block]")]
						: [];
				const last = blocks.at(-1);
				if (last && within.contains(last)) {
					return {
						block: Number(last.dataset.block),
						offset: last.textContent?.length ?? 0,
					};
				}
			}
			return null;
		}
		// Boundary is an Element inside `[data-block]`: count text before `el.childNodes[offset]`.
		const range = page.createRange();
		range.setStart(ownBlock, 0);
		range.setEnd(el, Math.min(offset, el.childNodes.length));
		return {
			block: Number(ownBlock.dataset.block),
			offset: range.toString().length,
		};
	}

	if (node.nodeType !== Node.TEXT_NODE) return null;
	const block = node.parentElement?.closest<HTMLElement>("[data-block]");
	if (!block || !within.contains(block)) return null;
	const walker = page.createTreeWalker(block, NodeFilter.SHOW_TEXT);
	let before = 0;
	while (walker.nextNode()) {
		const current = walker.currentNode;
		if (current === node) {
			return {
				block: Number(block.dataset.block),
				offset: before + offset,
			};
		}
		before += current.textContent?.length ?? 0;
	}
	return null;
}

/**
 * The normalized HighlightRange for the reader's current text selection inside `within`
 * (the paused full-text pane), or `null` when nothing non-whitespace is selected there.
 */
export function selectionRange(
	page: Document,
	within: Element,
	doc: SpeeedyDocument,
	selection: Selection | null = page.defaultView?.getSelection() ?? null,
): HighlightRange | null {
	if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
		return null;
	}
	const range = selection.getRangeAt(0);
	const start = positionForBoundary(
		page,
		within,
		range.startContainer,
		range.startOffset,
	);
	const end = positionForBoundary(
		page,
		within,
		range.endContainer,
		range.endOffset,
	);
	if (!start || !end) return null;
	return normalizeRange(doc, { start, end });
}
