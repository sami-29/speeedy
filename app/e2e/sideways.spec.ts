import { expect, test } from "@playwright/test";
import { settled } from "./motion.ts";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

for (const [width, height] of [
	[667, 375],
	[844, 390],
	[932, 430],
] as const) {
	test(`sideways at ${width}px the word and controls fit without scrolling`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height });
		await page.addInitScript(() => {
			localStorage.setItem("speeedy.reader", JSON.stringify({ textSize: 250 }));
		});
		await page.goto("/library");
		await page.getByRole("button", { name: /Welcome to Speeedy/ }).click();
		await expect(page.getByTestId("word")).toHaveText("Welcome");
		await page.evaluate(() => document.fonts.ready);
		await settled(page);
		const area = await page.locator("[data-reading-area]").boundingBox();
		if (!area) throw new Error("Missing reading area");
		expect(area.height).toBeGreaterThan(0);
		const pivot = await page
			.getByTestId("word")
			.locator('[data-part="pivot"]')
			.evaluate((el) => {
				const box = el.getBoundingClientRect();
				const tick = getComputedStyle(el, "::after");
				const extent =
					Number.parseFloat(tick.top) +
					Number.parseFloat(tick.height) -
					box.height;
				return {
					x: box.left + box.width / 2,
					top: box.top - extent,
					bottom: box.bottom + extent,
				};
			});
		expect(pivot.x).toBeCloseTo(width / 2, 0);
		expect(pivot.top).toBeGreaterThanOrEqual(area.y - 1);
		expect(pivot.bottom).toBeLessThanOrEqual(area.y + area.height + 1);
		expect(
			await page.evaluate(() => document.documentElement.scrollHeight),
		).toBe(height);

		const buttons = page.getByRole("main").getByRole("button");
		const missed = await buttons.evaluateAll((nodes) =>
			nodes
				.filter((el) => {
					const box = el.getBoundingClientRect();
					const x = box.left + box.width / 2;
					const y = box.top + box.height / 2;
					return (
						box.width < 44 ||
						box.height < 44 ||
						[-21, 0, 21].some(
							(d) =>
								!el.contains(document.elementFromPoint(x + d, y)) ||
								!el.contains(document.elementFromPoint(x, y + d)),
						)
					);
				})
				.map((el) => el.getAttribute("aria-label") ?? el.textContent),
		);
		expect(missed).toEqual([]);
	});
}

test("Listen keeps the first word visible beside Voice on a sideways phone", async ({
	page,
}) => {
	await page.setViewportSize({ width: 667, height: 375 });
	await page.goto("/library");
	await page.getByRole("button", { name: /Welcome to Speeedy/ }).click();
	await page.getByRole("button", { name: "Listen", exact: true }).click();
	const pane = page.getByTestId("listen");
	await expect(pane).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
	await settled(page);
	// A clipped line still has a bounding box. Check the word itself is on screen.
	const word = pane.locator('[data-state="now"]').first();
	await expect
		.poll(() =>
			word.evaluate((el) => {
				const box = el.getBoundingClientRect();
				return el.contains(
					document.elementFromPoint(
						box.left + box.width / 2,
						box.top + box.height / 2,
					),
				);
			}),
		)
		.toBe(true);
	await page.getByRole("button", { name: /^Voice / }).click();
	await expect(
		page.getByRole("button", { name: "Faster voice" }),
	).toBeVisible();
});

test("Words around and the paused sentence stay clear of sideways controls", async ({
	page,
}) => {
	await page.setViewportSize({ width: 667, height: 375 });
	await page.addInitScript(() => {
		localStorage.setItem(
			"speeedy.reader",
			JSON.stringify({
				textSize: 250,
				peripheral: true,
				peripheralCount: 3,
				pauseView: "context",
				countdown: false,
			}),
		);
	});
	await page.goto("/library");
	await page.getByRole("button", { name: /Welcome to Speeedy/ }).click();
	await expect(page.getByTestId("word")).toHaveText("Welcome");
	await page.getByTestId("seek-bar").click();
	await expect(page.getByRole("button", { name: "Undo jump" })).toBeVisible();
	const area = await page.locator("[data-reading-area]").boundingBox();
	if (!area) throw new Error("Missing reading area");
	for (const id of ["peripheral-before", "peripheral-after"]) {
		const row = await page.getByTestId(id).boundingBox();
		if (!row) throw new Error(id);
		expect.soft(row.y).toBeGreaterThanOrEqual(area.y);
		expect.soft(row.y + row.height).toBeLessThanOrEqual(area.y + area.height);
	}
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Pause", exact: true }),
	).toBeVisible();
	await page.keyboard.press("k");
	const sentence = page.getByTestId("paused-sentence");
	await expect(sentence).toBeVisible();
	const word = await page.getByTestId("word").boundingBox();
	if (!word) throw new Error("Missing word");
	expect((await sentence.boundingBox())?.y).toBeGreaterThanOrEqual(
		word.y + word.height,
	);
});
