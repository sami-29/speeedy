import type { Page } from "@playwright/test";

type Recorded = { __words: string[] };

/**
 * Records every word the reader shows, from before the page loads. Polling the word element
 * can miss one that is on screen for less than a poll; a MutationObserver in the page cannot.
 */
export async function recordWords(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const seen: string[] = [];
		(window as unknown as Recorded).__words = seen;
		new MutationObserver(() => {
			const text =
				document.querySelector('[data-testid="word"]')?.textContent ?? "";
			if (text && text !== seen[seen.length - 1]) seen.push(text);
		}).observe(document, {
			subtree: true,
			childList: true,
			characterData: true,
		});
	});
}

/** The words `recordWords` has seen so far, in order. */
export function recordedWords(page: Page): Promise<string[]> {
	return page.evaluate(() => (window as unknown as Recorded).__words);
}
