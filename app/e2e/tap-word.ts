import type { Locator, Page } from "@playwright/test";

/** A click in the middle of a word of the running text, found by its exact text. */
export async function tapWord(page: Page, within: Locator, target: string) {
	const at = await within.evaluate((root, find) => {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const pattern = new RegExp(`(^|\\s)${find}(?=[\\s.]|$)`);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = node.textContent ?? "";
			const match = pattern.exec(text);
			if (!match) continue;
			const offset = match.index + match[1].length;
			const range = document.createRange();
			range.setStart(node, offset);
			range.setEnd(node, offset + 1);
			const box = range.getBoundingClientRect();
			return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		}
		throw new Error(`no word ${find}`);
	}, target);
	await page.mouse.click(at.x, at.y);
}
