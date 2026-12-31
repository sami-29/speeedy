import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openHydrated } from "./hydrated.ts";
import { settled } from "./motion.ts";
import { chooseTheme, saveTheme } from "./theme.ts";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

// The public pages stay in Editorial light whatever the reader saved, so each is scanned once
// at each width, with another Theme and dark saved to show that neither leaks in.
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
	"/swiftread-alternative",
	"/learn",
	"/privacy",
	"/terms",
	"/privacy/events",
	"/plus",
	"/support",
	"/share-link",
	"/changelog",
];

for (const route of publicRoutes) {
	test(`axe passes on ${route} at 390px and 1440px`, async ({ page }) => {
		await saveTheme(page, "cozy", "dark");
		for (const [width, height] of [
			[390, 844],
			[1440, 900],
		] as const) {
			await page.setViewportSize({ width, height });
			await openHydrated(page, route);
			await page.evaluate(() => document.fonts.ready);
			await settled(page);
			expect(
				await page.evaluate(() => ({ ...document.documentElement.dataset })),
			).toMatchObject({ theme: "editorial", scheme: "light" });
			const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
			expect(results.violations, `${width}px`).toEqual([]);
		}
	});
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
