import { expect, type Locator, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { seedSessions, storedSessions } from "./sessions.ts";

const cue = "Tap Play and focus on the highlighted letter.";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

async function sample(page: Page) {
	await page.goto("/library");
	await page.getByRole("button", { name: /Welcome to Speeedy/ }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await page.evaluate(() => document.fonts.ready);
	await settled(page);
}

// Sample the two axes through the target. A neighbour covering even the
// outermost pixel, or the word intercepting the tap, fails the check.
async function checkTarget(target: Locator) {
	const misses = await target.evaluate((el) => {
		const box = el.getBoundingClientRect();
		const x = box.left + box.width / 2;
		const y = box.top + box.height / 2;
		const missed = [];
		for (let offset = -21.5; offset < 22; offset++) {
			if (
				!el.contains(document.elementFromPoint(x + offset, y)) ||
				!el.contains(document.elementFromPoint(x, y + offset))
			)
				missed.push(offset);
		}
		return missed;
	});
	expect
		.soft(misses, (await target.getAttribute("aria-label")) ?? "Play")
		.toEqual([]);
}

for (const viewport of [
	{ width: 390, height: 844 },
	{ width: 320, height: 568 },
]) {
	test.describe(`phone reader at ${viewport.width}px`, () => {
		test.use({ viewport });

		test("only the first paused RSVP shows how to start", async ({ page }) => {
			await sample(page);
			const hint = page.getByText(cue, { exact: true });
			await expect(hint).toBeVisible();
			const controls = page.getByTestId("controls");
			const paused = await controls.boundingBox();
			await page.getByRole("button", { name: "Pacer", exact: true }).click();
			await expect(hint).toBeHidden();
			await page.getByRole("button", { name: "RSVP", exact: true }).click();
			await expect(hint).toBeVisible();
			await page.getByRole("button", { name: "Play", exact: true }).click();
			await expect(page.getByTestId("word")).not.toHaveText("Welcome");
			await expect(hint).toBeHidden();
			expect(await controls.boundingBox()).toEqual(paused);
			await page.keyboard.press("k");
			await expect(
				page.getByRole("button", { name: "Play", exact: true }),
			).toBeVisible();
			await expect(hint).toBeHidden();
			await page.getByRole("button", { name: "New text", exact: true }).click();
			await expect
				.poll(async () => (await storedSessions(page)).length)
				.toBe(1);
			await page.goto("/library");
			await page
				.getByRole("button", { name: /^Resume .*Welcome to Speeedy/ })
				.click();
			await expect(page.getByTestId("word")).toBeVisible();
			await expect(hint).toBeHidden();
		});

		test("the word leaves all six skips and the speed controls easy to tap", async ({
			page,
		}) => {
			await sample(page);
			const controls = page.getByTestId("controls");
			const skips = controls
				.getByRole("group", { name: /^(Rewind|Skip forward)$/ })
				.getByRole("button");
			await expect(skips).toHaveCount(6);
			for (const target of await skips.all()) await checkTarget(target);
			for (const name of ["Play", "Slower", "Faster"]) {
				await checkTarget(controls.getByRole("button", { name, exact: true }));
			}
			await checkTarget(
				controls.getByRole("slider", { name: "Reading speed" }),
			);

			const seek = page.getByTestId("seek-bar");
			const height = await seek.evaluate((el) => {
				const { top, width } = el.getBoundingClientRect();
				let hits = 0;
				for (let y = top - 16; y < top + 24; y++) {
					const x = width / 2;
					if (el.contains(document.elementFromPoint(x, y))) {
						if (
							document
								.elementsFromPoint(x, y)
								.some((node) => node.closest("button"))
						)
							return 0;
						hits++;
					}
				}
				return hits;
			});
			expect.soft(height).toBeGreaterThanOrEqual(24);
			if (viewport.width === 390) {
				const title = page
					.getByTestId("reader-strip")
					.getByText("Welcome to Speeedy", { exact: true })
					.filter({ visible: true });
				expect
					.soft(await title.evaluate((el) => el.scrollWidth - el.clientWidth))
					.toBe(0);
			}

			await page.getByRole("button", { name: "Listen", exact: true }).click();
			await page.getByRole("button", { name: /^Voice / }).click();
			for (const name of ["Slower voice", "Faster voice"]) {
				const step = page.getByRole("button", { name });
				await step.scrollIntoViewIfNeeded();
				await checkTarget(step);
			}
		});
	});
}

test("the cue stays off the word on a phone held sideways", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await sample(page);
	const line = page.getByText(cue, { exact: true });
	await expect(line).toBeVisible();
	for (const viewport of [
		{ width: 844, height: 390 },
		{ width: 667, height: 375 },
	]) {
		await page.setViewportSize(viewport);
		await expect(line).toBeHidden();
	}
});

test("a reader with earlier Sessions never sees the cue flash", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await seedSessions(page, [{ wordsRead: 250, wpm: 250, activeMs: 60000 }]);
	await page.addInitScript((text) => {
		new MutationObserver(() => {
			if (document.body?.textContent.includes(text))
				document.documentElement.dataset.sawCue = "yes";
		}).observe(document, { subtree: true, childList: true });
	}, cue);
	await sample(page);
	await expect(page.locator("html")).not.toHaveAttribute("data-saw-cue", "yes");
});

for (const [width, height] of [
	[320, 568],
	[390, 844],
	[844, 390],
] as const) {
	test(`at ${width}x${height} the reader shows only what a thumb needs, and the settings hold the rest`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height });
		await page.goto("/library");
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill("A plain sentence with no heading. ".repeat(60));
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await expect(page.getByTestId("word")).toHaveText(/\S/);

		const button = (name: string) =>
			page.getByRole("button", { name, exact: true });
		for (const name of [
			"Theme",
			"Mute sounds",
			"Keyboard shortcuts",
			"Send feedback",
			"Back one chapter",
			"Forward one chapter",
		])
			await expect(button(name), name).toHaveCount(0);
		await expect(page.getByRole("link", { name: "Library" })).toHaveCount(0);

		// Every skip that does something here stays, with Play in the middle of them.
		for (const name of [
			"Back 5 words",
			"Back one sentence",
			"Back one paragraph",
			"Forward one paragraph",
		])
			await checkTarget(button(name));
		const play = await button("Play").boundingBox();
		const left = await button("Back one sentence").boundingBox();
		const right = await button("Forward one paragraph").boundingBox();
		if (!play || !left || !right) throw new Error("A button is missing");
		expect(
			Math.abs(
				play.x - (left.x + left.width) - (right.x - play.x - play.width),
			),
		).toBeLessThan(1);

		await button("Settings").click();
		const panel = page.getByTestId("settings-panel");
		await expect(
			panel.getByRole("checkbox", { name: "Mute all sounds" }),
		).toBeVisible();
		await panel.getByRole("button", { name: "Change Theme" }).click();
		await expect(page.getByRole("group", { name: "Theme" })).toBeVisible();
		await page.keyboard.press("Escape");
		await panel.getByRole("button", { name: "Send feedback" }).click();
		await expect(
			page.getByRole("dialog", { name: "Send feedback." }),
		).toBeVisible();
	});
}
