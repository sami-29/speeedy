import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { saveTheme } from "./theme.ts";

test.use({ serviceWorkers: "block" });

async function wordSize(page: Page) {
	return page.getByTestId("word").evaluate(async (word) => {
		// Let the resize observer run before reading the fitted word.
		await new Promise(requestAnimationFrame);
		await new Promise(requestAnimationFrame);
		return Number.parseFloat(getComputedStyle(word).fontSize);
	});
}

for (const [width, height, theme, dyslexiaFont, reducedMotion] of [
	[320, 568, "speeedy", false, "reduce"],
	[390, 844, "speeedy", false, "reduce"],
	[1440, 900, "speeedy", false, "reduce"],
	[390, 844, "editorial", true, "no-preference"],
	[1440, 900, "cozy", false, "no-preference"],
	[320, 568, "speeedy", true, "no-preference"],
] as const) {
	test(`${theme} (${reducedMotion}): opening a text at ${width}px fits the first word without a resize`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height });
		await page.emulateMedia({ reducedMotion });
		await saveTheme(page, theme, "light");
		await page.addInitScript((dyslexiaFont) => {
			localStorage.setItem(
				"speeedy.reader",
				JSON.stringify({ textSize: 250, dyslexiaFont }),
			);
		}, dyslexiaFont);
		await page.goto("/library");
		await page.getByRole("button", { name: /Welcome to Speeedy/ }).click();
		await expect(page.getByTestId("word")).toHaveText("Welcome");
		await page.evaluate(() => document.fonts.ready);
		await settled(page);
		const first = await wordSize(page);
		await page.setViewportSize({ width: width + 24, height });
		await wordSize(page);
		await page.setViewportSize({ width, height });
		expect(Math.abs(first - (await wordSize(page)))).toBeLessThan(0.5);
	});
}
