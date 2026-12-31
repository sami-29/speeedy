import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { notesHeard, recordNotes } from "./notes-heard.ts";
import { seedSessions, storedSessions } from "./sessions.ts";
import { settings } from "./settings-panel.ts";
import { chooseTheme } from "./theme.ts";

// Twelve words: about three seconds at the default speed.
const SHORT = "one two three four five six seven eight nine ten eleven twelve";
const LONG = Array.from({ length: 300 }, (_, i) => `word${i + 1}`).join(" ");

/** The unlock chime's second note: only the default chime, Fifth, plays it. */
const FIFTH_TOP = 1318.5;

async function open(page: Page, text: string) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

async function readToTheEnd(page: Page, text = SHORT) {
	await open(page, text);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	const panel = page.getByRole("region", { name: "Session done" });
	await expect(panel).toBeVisible({ timeout: 15_000 });
	return panel;
}

/** Animations running inside the panel. */
const animations = (page: Page) =>
	page
		.getByRole("region", { name: "Session done" })
		.evaluate(
			(panel) =>
				panel.getAnimations({ subtree: true }).length +
				[...panel.querySelectorAll("*")].filter(
					(each) => getComputedStyle(each).animationName !== "none",
				).length,
		);

test.describe("the Session-end panel", () => {
	test("shows the Session's words and time inline at the last word, and saves the Session as finished", async ({
		page,
	}) => {
		const panel = await readToTheEnd(page);
		await expect(panel.getByTestId("session-words")).toHaveText("12 words");
		await expect(panel.getByTestId("session-time")).toHaveText(/^\d+ s$/);
		// Too few words for a speed that means anything.
		await expect(panel.getByTestId("session-wpm")).toHaveCount(0);
		// Inline in the reading space, never a modal.
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(
			page.locator("[data-reading-area]").getByRole("region", {
				name: "Session done",
			}),
		).toBeVisible();

		await expect
			.poll(async () =>
				(await storedSessions(page)).map((each) => each.finished),
			)
			.toEqual([true]);

		await panel.getByRole("button", { name: "Close" }).click();
		await expect(panel).toHaveCount(0);
	});

	test("shows the WPM from 20 words read, and not at 19", async ({ page }) => {
		const words = (count: number) => LONG.split(" ").slice(0, count).join(" ");
		const twenty = await readToTheEnd(page, words(20));
		await expect(twenty.getByTestId("session-words")).toHaveText("20 words");
		await expect(twenty.getByTestId("session-wpm")).toHaveText(/^\d+ WPM$/);

		await page.getByRole("button", { name: "New text", exact: true }).click();
		// The old text has gone once there is a box for a new one.
		await expect(
			page.getByRole("textbox", { name: "Text to read" }),
		).toBeVisible();
		const nineteen = await readToTheEnd(page, words(19));
		await expect(nineteen.getByTestId("session-words")).toHaveText("19 words");
		await expect(nineteen.getByTestId("session-wpm")).toHaveCount(0);
	});

	test("unlocks what the Session earned, with motion and the chime", async ({
		page,
	}) => {
		await recordNotes(page);
		const panel = await readToTheEnd(page);
		// Reading a text to its last word earns First finish.
		const badge = panel.getByRole("img", { name: "First finish, earned" });
		await expect(badge).toBeVisible();
		await expect(panel.getByText("Unlocked")).toBeVisible();
		await expect.poll(() => animations(page)).toBeGreaterThan(0);
		await expect
			.poll(async () =>
				(await notesHeard(page)).some((n) => n.hz === FIFTH_TOP),
			)
			.toBe(true);
		await expect(
			panel.getByRole("link", { name: "See it on your profile" }),
		).toHaveAttribute("href", "/account");
	});

	test("under reduced motion shows the unlock at its end and keeps the chime", async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await recordNotes(page);
		const panel = await readToTheEnd(page);
		await expect(
			panel.getByRole("img", { name: "First finish, earned" }),
		).toBeVisible();
		await expect
			.poll(async () =>
				(await notesHeard(page)).some((n) => n.hz === FIFTH_TOP),
			)
			.toBe(true);
		expect(await animations(page)).toBe(0);
		await page.waitForTimeout(300);
		expect(await animations(page)).toBe(0);
	});

	test("plays no unlock, and no chime, with Show achievements off", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem(
				"speeedy.profile",
				JSON.stringify({ showAchievements: false }),
			),
		);
		await recordNotes(page);
		const panel = await readToTheEnd(page);
		await expect(panel.getByTestId("session-words")).toHaveText("12 words");
		await page.waitForTimeout(1_500);
		await expect(panel.getByRole("img")).toHaveCount(0);
		expect((await notesHeard(page)).some((n) => n.hz === FIFTH_TOP)).toBe(
			false,
		);
	});

	test("an achievement earned in a Session that ends early plays no unlock: it raises the dot and New", async ({
		page,
	}) => {
		// Night owl and Early bird read the clock: at midday this Session earns First thousand
		// alone, whenever the suite runs. Time still flows from there.
		const noon = new Date();
		noon.setHours(12, 0, 0, 0);
		await page.clock.install({ time: noon });
		// 995 words read before: a few more earn First thousand.
		await seedSessions(page, [{ wordsRead: 995, wpm: 200, activeMs: 298_500 }]);
		await page.goto("/account");
		await expect(page.getByTestId("earned-count")).toHaveText("0 of 20");

		await recordNotes(page);
		await open(page, LONG);
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expect(page.getByTestId("word")).toHaveText(/^word(1\d|[2-9]\d)$/, {
			timeout: 10_000,
		});
		await page.getByRole("button", { name: "Pause" }).click();
		await page.getByRole("button", { name: "New text", exact: true }).click();
		// Leaving the text saves the Session.
		await expect.poll(async () => (await storedSessions(page)).length).toBe(2);

		await page.goto("/library");
		const link = page.getByRole("link", { name: /^Your profile/ });
		await expect(link.getByTestId("avatar-dot")).toBeVisible();
		await expect(
			page.getByRole("region", { name: "Session done" }),
		).toHaveCount(0);
		expect((await notesHeard(page)).some((n) => n.hz === FIFTH_TOP)).toBe(
			false,
		);

		await link.click();
		const shelf = page.getByRole("region", { name: "Earned" });
		await expect(
			shelf.getByRole("img", { name: "First thousand, earned" }),
		).toBeVisible();
		await expect(shelf.getByText("New", { exact: true })).toHaveCount(1);
	});

	for (const viewport of [
		{ name: "390px", width: 390, height: 844 },
		{ name: "1440px", width: 1440, height: 900 },
	]) {
		for (const appearance of ["Light", "Dark"] as const) {
			test(`passes axe at ${viewport.name} in ${appearance.toLowerCase()}`, async ({
				page,
			}) => {
				await page.setViewportSize(viewport);
				await page.emulateMedia({ reducedMotion: "reduce" });
				await page.goto("/reader");
				await chooseTheme(page, { appearance });
				const panel = await readToTheEnd(page);
				await expect(
					panel.getByRole("img", { name: "First finish, earned" }),
				).toBeVisible();
				await page.evaluate(() => document.fonts.ready);
				await settled(page);
				const results = await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
					.analyze();
				expect(results.violations).toEqual([]);
			});
		}
	}
});

test.describe("the unlock chime in Sound settings", () => {
	test("is Fifth by default, can be previewed and changed, and Tick the sweep starts off", async ({
		page,
	}) => {
		await recordNotes(page);
		await open(page, SHORT);
		const panel = await settings(page);
		await panel.getByText("Achievement unlock").click();
		const chimes = panel.getByRole("group", { name: "Unlock chime" });
		await expect(chimes.getByRole("radio", { name: "Fifth" })).toBeChecked();
		for (const name of ["Small bell", "Three up", "Set blips"]) {
			await expect(chimes.getByRole("radio", { name })).not.toBeChecked();
		}
		await chimes.getByRole("button", { name: "Preview Fifth" }).click();
		await expect
			.poll(async () =>
				(await notesHeard(page)).some((n) => n.hz === FIFTH_TOP),
			)
			.toBe(true);
		const sweep = panel.getByRole("checkbox", { name: "Tick the sweep" });
		await expect(sweep).not.toBeChecked();

		await chimes.getByRole("radio", { name: "Small bell" }).check();
		await sweep.check();
		// Kept on this device, beside the other sound choices.
		const saved = await page.evaluate(() =>
			JSON.parse(localStorage.getItem("speeedy.audio") ?? "{}"),
		);
		expect(saved).toMatchObject({ unlockChime: "bell", sweepTick: true });
	});
});
