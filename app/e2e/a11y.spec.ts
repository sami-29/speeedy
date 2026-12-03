import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { chooseTheme } from "./theme.ts";

const routes = [
	"/",
	"/pdf-speed-reader",
	"/epub-speed-reader",
	"/adhd-reading-tool",
	"/reading-speed-test",
	"/text-to-speech-reader",
	"/spreeder-alternative",
	"/learn",
	"/learn/how-to-read-faster",
	"/learn/what-is-rsvp",
	"/learn/average-reading-speed",
	"/privacy",
	"/terms",
	"/privacy/events",
	"/reader",
	"/library",
	"/stats",
	"/training",
	"/s",
	"/account",
];
const viewports = [
	{ name: "390px", width: 390, height: 844 },
	{ name: "desktop", width: 1280, height: 800 },
];

for (const viewport of viewports) {
	for (const route of routes) {
		test(`axe passes on ${route} at ${viewport.name}`, async ({ page }) => {
			await page.setViewportSize({
				width: viewport.width,
				height: viewport.height,
			});
			await page.goto(route);
			await page.evaluate(() => document.fonts.ready);
			await settled(page);
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
		});
	}
}

for (const theme of ["Speeedy", "Editorial (experimental)", "Cozy"] as const) {
	for (const appearance of ["Light", "Dark"] as const) {
		test(`axe passes on ${theme} in ${appearance.toLowerCase()}`, async ({
			page,
		}) => {
			await page.goto("/reader");
			await chooseTheme(page, { theme, appearance });
			await settled(page);
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
		});
	}
}

test("axe passes with the Theme menu open", async ({ page }) => {
	await page.goto("/reader");
	await page.getByRole("button", { name: "Theme", exact: true }).click();
	await expect(page.getByRole("radio", { name: "Cozy" })).toBeVisible();
	await settled(page);
	const results = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
		.analyze();
	expect(results.violations).toEqual([]);
});
