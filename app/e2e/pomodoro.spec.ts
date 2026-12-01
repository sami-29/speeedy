import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settings } from "./settings-panel";

// Enough words for every round: sixteen minutes at 250 WPM.
const TEXT = Array.from({ length: 4_000 }, (_, i) => `w${i + 1}`).join(" ");

const word = (page: Page) => page.getByTestId("word");
const timer = (page: Page) => page.getByTestId("pomodoro-timer");
const breakScreen = (page: Page) => page.getByTestId("pomodoro-break");
const breakLeft = (page: Page) => page.getByTestId("pomodoro-break-left");
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
const field = (page: Page, label: string) =>
	page.getByRole("spinbutton", { name: new RegExp(`^${label}\\b`) });

async function start(page: Page) {
	// The page's own clock, so a round of minutes can pass in a moment.
	await page.clock.install();
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await button(page, "Start").click();
	await expect(word(page)).toHaveText(/\S/);
	await button(page, "Pause").click();
	await expect(button(page, "Play")).toBeVisible();
}

async function setNumber(page: Page, label: string, value: number) {
	await field(page, label).fill(String(value));
	await field(page, label).press("Enter");
}

/** Turn the timer on from the panel, with a 5-minute round and a 1-minute break. */
async function turnOn(page: Page) {
	const panel = await settings(page);
	await panel.getByRole("checkbox", { name: "Pomodoro timer" }).check();
	await setNumber(page, "Focus length", 5);
	await setNumber(page, "Break length", 1);
	await button(page, "Close settings").click();
}

/** Read until the round runs out. */
async function readARound(page: Page) {
	await button(page, "Play").click();
	await expect(button(page, "Pause")).toBeVisible();
	await page.clock.fastForward("05:01");
	await expect(breakScreen(page)).toBeVisible();
}

async function pageScroll(page: Page) {
	return page.evaluate(() => ({
		down:
			document.documentElement.scrollHeight -
			document.documentElement.clientHeight,
		across:
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	}));
}

/** The reading time of every Session the Library holds, in milliseconds. */
const activeMs = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<number>((resolve, reject) => {
				const open = indexedDB.open("speeedy-library");
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const all = db
						.transaction("sessions")
						.objectStore("sessions")
						.getAll();
					all.onerror = () => reject(all.error);
					all.onsuccess = () => {
						db.close();
						const rows = all.result as { activeMs: number }[];
						resolve(rows.reduce((sum, row) => sum + row.activeMs, 0));
					};
				};
			}),
	);

test.describe("Pomodoro", () => {
	test("is off until turned on, with 1.x's lengths, and the choice is kept", async ({
		page,
	}) => {
		await start(page);
		await expect(timer(page)).toHaveCount(0);
		const panel = await settings(page);
		const on = panel.getByRole("checkbox", { name: "Pomodoro timer" });
		await expect(on).not.toBeChecked();
		await expect(field(page, "Focus length")).toHaveCount(0);

		await on.check();
		await expect(field(page, "Focus length")).toHaveValue("25");
		await expect(field(page, "Break length")).toHaveValue("5");
		await expect(field(page, "Long break length")).toHaveValue("20");
		await expect(field(page, "Rounds before a long break")).toHaveValue("4");
		await expect(
			panel.getByRole("checkbox", { name: "Show the timer" }),
		).toBeChecked();
		await expect(timer(page)).toHaveText("Break in 25:00", {
			useInnerText: true,
		});

		await setNumber(page, "Focus length", 50);
		await setNumber(page, "Break length", 10);
		await setNumber(page, "Long break length", 30);
		await setNumber(page, "Rounds before a long break", 3);
		await expect(timer(page)).toHaveText("Break in 50:00", {
			useInnerText: true,
		});

		await page.reload();
		await settings(page);
		await expect(on).toBeChecked();
		await expect(field(page, "Focus length")).toHaveValue("50");
		await expect(field(page, "Break length")).toHaveValue("10");
		await expect(field(page, "Long break length")).toHaveValue("30");
		await expect(field(page, "Rounds before a long break")).toHaveValue("3");

		await on.uncheck();
		await expect(timer(page)).toHaveCount(0);
	});

	test("a break pauses reading, counts down, and waits for the reader", async ({
		page,
	}) => {
		await start(page);
		await turnOn(page);
		await readARound(page);

		await expect(page.getByRole("dialog", { name: "Break." })).toBeVisible();
		await expect(breakLeft(page)).toHaveText(/^(1:00|0:5\d)$/);
		const held = await word(page).textContent();

		// It counts down while reading is paused, and a stray Space does not read on.
		await page.clock.fastForward("00:30");
		await expect(breakLeft(page)).toHaveText(/^0:(30|2\d)$/);
		await page.keyboard.press(" ");
		await expect(breakScreen(page)).toBeVisible();
		await expect(word(page)).toHaveText(held ?? "");

		// Running out changes the screen, not the reading.
		await page.clock.fastForward("01:00");
		await expect(
			page.getByRole("dialog", { name: "Break over." }),
		).toBeVisible();
		await expect(breakLeft(page)).toHaveText("0:00");
		await page.clock.runFor(2_000);
		await expect(word(page)).toHaveText(held ?? "");

		await button(page, "Resume reading").click();
		await expect(breakScreen(page)).toHaveCount(0);
		await expect(button(page, "Pause")).toBeVisible();
		await expect(word(page)).not.toHaveText(held ?? "");
		await expect(timer(page)).toHaveText(/^Break in (5:00|4:5\d)$/, {
			useInnerText: true,
		});
	});

	test("a break can be made longer, skipped, or closed without reading on", async ({
		page,
	}) => {
		await start(page);
		await turnOn(page);
		await readARound(page);

		await button(page, "5 more minutes").click();
		await expect(breakLeft(page)).toHaveText(/^(6:00|5:5\d)$/);
		await button(page, "Skip break").click();
		await expect(breakScreen(page)).toHaveCount(0);
		await expect(button(page, "Pause")).toBeVisible();

		await page.clock.fastForward("05:01");
		await expect(breakScreen(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(breakScreen(page)).toHaveCount(0);
		await expect(button(page, "Play")).toBeVisible();
		await expect(button(page, "Play")).toBeFocused();
	});

	test("a refresh during a break keeps the break, and reading stays paused", async ({
		page,
	}) => {
		await start(page);
		await turnOn(page);
		await readARound(page);

		await page.reload();
		await expect(breakScreen(page)).toBeVisible();
		await expect(word(page)).toHaveText(/\S/);
		const held = await word(page).textContent();
		await page.clock.runFor(3_000);
		await expect(word(page)).toHaveText(held ?? "");
		await page.keyboard.press("Escape");
		await expect(button(page, "Play")).toBeVisible();
	});

	test("the timer stays on, quietly, in the focus state, unless the reader hides it", async ({
		page,
	}) => {
		await start(page);
		await turnOn(page);
		await button(page, "Play").click();
		await page.keyboard.press("f");
		await expect(page.locator("html")).toHaveAttribute("data-focus", "on");
		await expect(page.locator("header")).toBeHidden();
		await expect(timer(page)).toBeInViewport({ ratio: 1 });
		// Whole minutes only: no seconds ticking at the edge of the eye.
		await expect(timer(page)).toHaveText("Break in 5 min", {
			useInnerText: true,
		});

		await page.keyboard.press("Escape");
		await expect(timer(page)).toHaveText(/^Break in \d:\d\d$/, {
			useInnerText: true,
		});

		const panel = await settings(page);
		await panel.getByRole("checkbox", { name: "Show the timer" }).uncheck();
		await expect(timer(page)).toHaveCount(0);
		await button(page, "Close settings").click();
		await page.keyboard.press("f");
		await expect(page.locator("html")).toHaveAttribute("data-focus", "on");
		await expect(timer(page)).toHaveCount(0);

		// Hidden is not off: the break still comes.
		await page.clock.fastForward("05:01");
		await expect(breakScreen(page)).toBeVisible();
	});

	for (const width of [320, 390, 1440]) {
		test(`the break screen and the timer never scroll the page at ${width}px`, async ({
			page,
		}) => {
			await page.setViewportSize({
				width,
				height: width < 800 ? 640 : 900,
			});
			await start(page);
			await turnOn(page);
			await expect(timer(page)).toBeInViewport({ ratio: 1 });
			expect(await pageScroll(page)).toEqual({ down: 0, across: 0 });
			await readARound(page);
			for (const name of ["Skip break", "5 more minutes"]) {
				await expect(button(page, name)).toBeInViewport({ ratio: 1 });
			}
			expect(await pageScroll(page)).toEqual({ down: 0, across: 0 });
		});
	}

	test("break time never counts as reading time", async ({ page }) => {
		await start(page);
		await turnOn(page);
		await readARound(page);
		await page.clock.fastForward("10:00");
		await page.keyboard.press("Escape");
		// Leaving the text saves the Session.
		await button(page, "New text").click();
		await expect(page.getByTestId("start-panel")).toBeVisible();
		await page.clock.runFor(1_000);

		await expect.poll(() => activeMs(page)).toBeGreaterThan(0);
		const total = await activeMs(page);
		expect(total).toBeGreaterThanOrEqual(5 * 60_000);
		expect(total).toBeLessThan(6 * 60_000);
	});

	test("the break screen has no accessibility violations", async ({ page }) => {
		await start(page);
		await turnOn(page);
		await readARound(page);
		const { violations } = await new AxeBuilder({ page }).analyze();
		expect(violations).toEqual([]);
	});
});
