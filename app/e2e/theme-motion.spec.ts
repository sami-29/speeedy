import { expect, test } from "@playwright/test";

// 1.x's motion, which the Speeedy Theme carries: a page fades in, the dot grid drifts and
// each word flashes in. Reduced motion stops all three.

type Motion = { pageEntries: number; drifts: number; flashes: number };

for (const reducedMotion of ["no-preference", "reduce"] as const) {
	test(`Speeedy ${reducedMotion === "reduce" ? "stops motion under reduced motion" : "fades each page in, drifts its dot grid and flashes each word"}`, async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion });
		await page.addInitScript(() => {
			const motion = { pageEntries: 0, drifts: 0, flashes: 0 };
			Object.assign(window, { motion });
			window.addEventListener("animationstart", (event) => {
				const target = event.target;
				if (!(target instanceof HTMLElement)) return;
				if (event.animationName === "page-enter") motion.pageEntries++;
				if (target === document.body && event.pseudoElement === "::before") {
					motion.drifts++;
				}
				if (target.matches('[data-testid="word"]')) motion.flashes++;
			});
		});
		const motion = () =>
			page.evaluate(() => ({
				...(window as unknown as { motion: Motion }).motion,
			}));
		await page.goto("/library");
		await expect(page.locator("main h1")).toBeVisible();
		await page.waitForTimeout(500);
		const first = await motion();
		await page.getByRole("link", { name: "Training", exact: true }).click();
		await expect(
			page.getByRole("heading", { level: 1, name: "Training" }),
		).toBeVisible();
		await page.waitForTimeout(500);
		const second = await motion();
		await page.getByRole("link", { name: "Reader", exact: true }).click();
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill(`First second ${"following ".repeat(30)}last.`);
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expect(page.getByTestId("word")).toHaveText("following");
		await page.waitForTimeout(700);
		const played = await motion();

		if (reducedMotion === "reduce") {
			expect(played).toEqual({ pageEntries: 0, drifts: 0, flashes: 0 });
		} else {
			expect(first.pageEntries).toBeGreaterThanOrEqual(1);
			// A page reached without a reload fades in too.
			expect(second.pageEntries).toBeGreaterThan(first.pageEntries);
			expect(played.drifts).toBeGreaterThanOrEqual(1);
			// One flash a word: three or more have been shown.
			expect(played.flashes).toBeGreaterThanOrEqual(3);
		}
	});
}

test("Editorial has none of Speeedy's motion", async ({ page }) => {
	await page.addInitScript(() => {
		localStorage.setItem("speeedy.theme", "editorial");
		const seen: string[] = [];
		Object.assign(window, { seen });
		window.addEventListener("animationstart", (event) => {
			seen.push(event.animationName);
		});
	});
	await page.goto("/reader");
	await page
		.getByRole("textbox", { name: "Text to read" })
		.fill(`First second ${"following ".repeat(30)}last.`);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText("following");
	await page.waitForTimeout(700);
	const seen = await page.evaluate(
		() => (window as unknown as { seen: string[] }).seen,
	);
	expect(seen.filter((name) => /page-enter|drift|flash/.test(name))).toEqual(
		[],
	);
});
