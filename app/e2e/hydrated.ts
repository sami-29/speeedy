import type { Page } from "@playwright/test";

/**
 * Opens a page and waits until it has hydrated. A prerendered page shows its forms and inputs
 * before their handlers are attached: a form sent sooner posts natively and leaves the page,
 * and a file picked sooner is never read.
 */
export async function openHydrated(page: Page, path: string): Promise<void> {
	await page.goto(path);
	await page.locator("html[data-hydrated]").waitFor({ state: "attached" });
}
