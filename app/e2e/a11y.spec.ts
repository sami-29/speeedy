import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { chooseTheme, type Family, saveTheme } from "./theme.ts";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

// The front door, the search pages, /learn, the legal and the utility pages wear the reader's Theme, so
// each passes in every Theme, light and dark, on a phone and a wide screen.
const publicRoutes = [
	"/",
	"/pdf-speed-reader",
	"/epub-speed-reader",
	"/rsvp-reader",
	"/docx-speed-reader",
	"/adhd-reading-tool",
	"/reading-speed-test",
	"/text-to-speech-reader",
	"/spreeder-alternative",
	"/learn",
	"/privacy",
	"/terms",
	"/privacy/events",
	"/plus",
	"/support",
	"/share-link",
	"/changelog",
];
const families: Family[] = ["speeedy", "editorial", "cozy"];

for (const route of publicRoutes) {
	for (const family of families) {
		for (const scheme of ["light", "dark"] as const) {
			test(`axe passes on ${route} in ${family} ${scheme} at 390px and 1440px`, async ({
				page,
			}) => {
				await saveTheme(page, family, scheme);
				for (const [width, height] of [
					[390, 844],
					[1440, 900],
				] as const) {
					await page.setViewportSize({ width, height });
					await page.goto(route);
					await page.evaluate(() => document.fonts.ready);
					await settled(page);
					expect(
						await page.evaluate(() => document.documentElement.dataset.theme),
					).toBe(family);
					const results = await new AxeBuilder({ page })
						.withTags(TAGS)
						.analyze();
					expect(results.violations, `${width}px`).toEqual([]);
				}
			});
		}
	}
}

// The rest, in the default Theme, as a first visit sees it.
const routes = [
	"/learn/how-to-read-faster",
	"/learn/what-is-rsvp",
	"/learn/optimal-recognition-point",
	"/learn/average-reading-speed",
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
			const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
			expect(results.violations).toEqual([]);
		});
	}
}

for (const theme of ["Speeedy", "Editorial (experimental)", "Cozy"] as const) {
	for (const appearance of ["Light", "Dark"] as const) {
		test(`axe passes on ${theme} in ${appearance.toLowerCase()}`, async ({
			page,
		}) => {
			await page.goto("/library");
			await chooseTheme(page, { theme, appearance });
			await settled(page);
			const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
			expect(results.violations).toEqual([]);
		});
	}
}

test("axe passes with the Theme menu open", async ({ page }) => {
	await page.goto("/library");
	await page.getByRole("button", { name: "Theme", exact: true }).click();
	await expect(page.getByRole("radio", { name: "Cozy" })).toBeVisible();
	await settled(page);
	const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	expect(results.violations).toEqual([]);
});
