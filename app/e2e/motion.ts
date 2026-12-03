import type { Page } from "@playwright/test";

/**
 * Waits for every entrance to finish. A Theme may fade a page in, and a check of its colours
 * (axe) or of its boxes is of the page at rest. Endless animations are left running.
 */
export async function settled(page: Page): Promise<void> {
	await page.evaluate(async () => {
		await Promise.all(
			document
				.getAnimations()
				.filter(
					(animation) => animation.effect?.getTiming().iterations !== Infinity,
				)
				.map((animation) => animation.finished.catch(() => undefined)),
		);
	});
}
