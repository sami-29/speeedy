import { expect, type Locator, type Page, test } from "@playwright/test";
import { settings } from "./settings-panel.ts";
import { tapWord } from "./tap-word.ts";

// Back to the sentence: after a pause of 30 seconds or more, reading starts again at the
// beginning of the sentence. The page's clock is Playwright's: it is held still while the
// reader plays and pauses, so the Cursor stays where it is put, and moved on to make a pause.

const LONG = Array.from({ length: 60 }, (_, i) => `d${i + 1}`).join(" ");
const TEXT = `a1 a2 a3. b1 b2 b3 b4 b5 b6 b7 b8 b9 b10 b11 b12. c1 c2 c3. ${LONG}. e1 e2 e3.`;

const playButton = (page: Page) =>
	page.getByRole("button", { name: "Play", exact: true });
const pauseButton = (page: Page) =>
	page.getByRole("button", { name: "Pause", exact: true });
const modeButton = (page: Page, name: string) =>
	page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name, exact: true });
const pacer = (page: Page) => page.getByTestId("pacer");
const pausedText = (page: Page) => page.getByTestId("paused-text");
const nowIn = (within: Locator) => within.locator('[data-state="now"]');
const word = (page: Page) => page.getByTestId("word");

/** The word the Cursor is on, as the word count says: `12 / 80 words` is 12. */
async function place(page: Page): Promise<number> {
	const text = await page.getByTestId("word-count").textContent();
	return Number(text?.match(/^([\d,]+)/)?.[1]?.replace(/,/g, "") ?? Number.NaN);
}

async function open(page: Page) {
	await page.clock.install();
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(word(page)).toHaveText(/\S/);
}

/** Hold the page's clock still and return its time. */
async function hold(page: Page): Promise<number> {
	const now = await page.evaluate(() => Date.now());
	await page.clock.pauseAt(now + 1_000);
	return now + 1_000;
}

/** In Pacer, put the Cursor on `word` and pause there: the time stopped is now. */
async function pauseOn(page: Page, word: string): Promise<number> {
	await modeButton(page, "Pacer").click();
	await expect(pacer(page)).toBeVisible();
	await tapWord(page, pacer(page), word);
	await expect(nowIn(pacer(page))).toHaveText(word);
	const stopped = await hold(page);
	await playButton(page).click();
	await pauseButton(page).click();
	await expect(nowIn(pacer(page))).toHaveText(word);
	return stopped;
}

/** Play and pause at once, on a clock held still: where Play started. */
async function playFromHere(page: Page) {
	await playButton(page).click();
	await pauseButton(page).click();
}

test.describe("back to the sentence after a pause", () => {
	test("Play goes back to the sentence start at 30 seconds, not before", async ({
		page,
	}) => {
		await open(page);
		const stopped = await pauseOn(page, "b7");
		const before = await place(page);

		await page.clock.pauseAt(stopped + 29_000);
		await playFromHere(page);
		await expect(nowIn(pacer(page))).toHaveText("b7");
		expect(await place(page)).toBe(before);

		// That Play and pause started the 30 seconds again.
		await page.clock.pauseAt(stopped + 29_000 + 30_000);
		await playFromHere(page);
		await expect(nowIn(pacer(page))).toHaveText("b1");
		expect(await place(page)).toBe(before - 6);
	});

	test("goes back 40 words in a long sentence", async ({ page }) => {
		await open(page);
		const stopped = await pauseOn(page, "d50");
		await page.clock.pauseAt(stopped + 45_000);
		await playFromHere(page);
		await expect(nowIn(pacer(page))).toHaveText("d10");
	});

	test("a tap in RSVP's paused text goes to the sentence start and does not play", async ({
		page,
	}) => {
		await open(page);
		// The paused text shows from the first pause.
		await hold(page);
		await playFromHere(page);
		await expect(pausedText(page)).toBeVisible();
		await tapWord(page, pausedText(page), "b7");
		await expect(nowIn(pausedText(page))).toHaveText("b1");
		await expect(playButton(page)).toBeVisible();
		await tapWord(page, pausedText(page), "c2");
		await expect(nowIn(pausedText(page))).toHaveText("c1");
		await expect(playButton(page)).toBeVisible();
	});

	test("in RSVP the place moves before the countdown, from a key", async ({
		page,
	}) => {
		await open(page);
		const panel = await settings(page);
		await panel
			.getByRole("checkbox", { name: "Start countdown", exact: true })
			.check();
		await page.keyboard.press("Escape");
		const stopped = await pauseOn(page, "b7");
		// A change of Reading Mode while paused is not a move.
		await modeButton(page, "RSVP").click();
		await expect(word(page)).toHaveText("b7");
		await page.clock.pauseAt(stopped + 31_000);
		await page.locator("body").focus();
		await page.keyboard.press("k");
		// The count is on show with the clock held still: the Cursor has already moved.
		await expect(page.getByTestId("countdown")).toBeVisible();
		await page.keyboard.press("k");
		await expect(page.getByTestId("countdown")).toHaveCount(0);
		await expect(word(page)).toHaveText("b1");
	});

	test("does nothing with the switch off", async ({ page }) => {
		await open(page);
		const panel = await settings(page);
		const toggle = panel.getByRole("checkbox", {
			name: "Back to the sentence",
			exact: true,
		});
		await expect(toggle).toBeChecked();
		await toggle.uncheck();
		await page.keyboard.press("Escape");
		const stopped = await pauseOn(page, "b7");
		await page.clock.pauseAt(stopped + 120_000);
		await playFromHere(page);
		await expect(nowIn(pacer(page))).toHaveText("b7");
	});

	test("does nothing after the reader moved during the pause", async ({
		page,
	}) => {
		await open(page);
		const stopped = await pauseOn(page, "b7");
		await tapWord(page, pacer(page), "b9");
		await page.clock.pauseAt(stopped + 60_000);
		await playFromHere(page);
		await expect(nowIn(pacer(page))).toHaveText("b9");
	});

	test("works the same after the tab paused itself", async ({ page }) => {
		await open(page);
		const stopped = await pauseOn(page, "b7");
		await playButton(page).click();
		const visibility = (state: "hidden" | "visible") =>
			page.evaluate((value) => {
				Object.defineProperty(document, "visibilityState", {
					configurable: true,
					get: () => value,
				});
				document.dispatchEvent(new Event("visibilitychange"));
			}, state);
		await visibility("hidden");
		await expect(playButton(page)).toBeVisible();
		await visibility("visible");
		await expect(page.getByTestId("tab-pause-cue")).toBeVisible();
		await page.clock.pauseAt(stopped + 31_000);
		await playFromHere(page);
		await expect(nowIn(pacer(page))).toHaveText("b1");
	});

	test("a text opened again goes back from the time of its saved Position", async ({
		page,
	}) => {
		await open(page);
		const stopped = await pauseOn(page, "b7");
		// The pause's Position reaches the Library before the page goes.
		await page.waitForTimeout(500);
		await page.reload();
		await expect(word(page)).toHaveText("b7");
		await page.clock.pauseAt(stopped + 45_000);
		await playFromHere(page);
		await expect(nowIn(pausedText(page))).toHaveText("b1");
	});
});
