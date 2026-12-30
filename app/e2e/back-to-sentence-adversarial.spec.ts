import { expect, type Locator, type Page, test } from "@playwright/test";
import { settings } from "./settings-panel.ts";
import { tapWord } from "./tap-word.ts";

// Attacks on "back to the sentence" in the browser: a Timeline rebuilt under the Cursor while
// paused, settings opened and closed, and Play pressed again around the countdown. The page's
// clock is Playwright's, held still, as in back-to-sentence.spec.ts.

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
const nowIn = (within: Locator) => within.locator('[data-state="now"]');
const word = (page: Page) => page.getByTestId("word");
const pausedText = (page: Page) => page.getByTestId("paused-text");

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

async function hold(page: Page): Promise<number> {
	const now = await page.evaluate(() => Date.now());
	await page.clock.pauseAt(now + 1_000);
	return now + 1_000;
}

async function pauseOn(page: Page, target: string): Promise<number> {
	await modeButton(page, "Pacer").click();
	await expect(pacer(page)).toBeVisible();
	await tapWord(page, pacer(page), target);
	await expect(nowIn(pacer(page))).toHaveText(target);
	const stopped = await hold(page);
	await playButton(page).click();
	await pauseButton(page).click();
	await expect(nowIn(pacer(page))).toHaveText(target);
	return stopped;
}

async function playFromHere(page: Page) {
	await playButton(page).click();
	await pauseButton(page).click();
}

test.describe("back to the sentence: things that are not the reader moving", () => {
	test("words per flash changed during a long pause: Play still goes 40 words back", async ({
		page,
	}) => {
		await open(page);
		const stopped = await pauseOn(page, "d50");
		await modeButton(page, "RSVP").click();
		await expect(word(page)).toHaveText("d50");
		const before = await place(page);

		const panel = await settings(page);
		const more = panel.getByRole("button", {
			name: "More words per flash",
			exact: true,
		});
		await more.click();
		await more.click();
		await page.keyboard.press("Escape");
		// The rebuild waits on a timer and the worker: let both run.
		await page.clock.runFor(1_000);
		await page.waitForTimeout(500);
		await page.clock.runFor(1_000);
		await expect(word(page)).toHaveText(/^d50 d51 d52/);

		await page.clock.pauseAt(stopped + 45_000);
		await playFromHere(page);
		const after = await place(page);
		expect(before - after).toBeLessThanOrEqual(40);
		expect(before - after).toBeGreaterThanOrEqual(37);
	});

	test("settings opened and closed during a long pause are not a move", async ({
		page,
	}) => {
		await open(page);
		const stopped = await pauseOn(page, "b7");
		await settings(page);
		await page.keyboard.press("Escape");
		await settings(page);
		await page.keyboard.press("Escape");
		await page.clock.pauseAt(stopped + 31_000);
		await playFromHere(page);
		await expect(nowIn(pacer(page))).toHaveText("b1");
	});

	test("a countdown cancelled and started again does not go back a second time", async ({
		page,
	}) => {
		await open(page);
		const panel = await settings(page);
		await panel
			.getByRole("checkbox", { name: "Start countdown", exact: true })
			.check();
		await page.keyboard.press("Escape");
		const stopped = await pauseOn(page, "d50");
		await modeButton(page, "RSVP").click();
		await expect(word(page)).toHaveText("d50");
		await page.clock.pauseAt(stopped + 31_000);
		await page.locator("body").focus();
		await page.keyboard.press("k");
		await expect(page.getByTestId("countdown")).toBeVisible();
		await expect(word(page)).toHaveText("d10");
		await page.keyboard.press("k");
		await expect(page.getByTestId("countdown")).toHaveCount(0);
		await page.clock.pauseAt(stopped + 31_000 + 120_000);
		await page.keyboard.press("k");
		await expect(page.getByTestId("countdown")).toBeVisible();
		await expect(word(page)).toHaveText("d10");
	});

	test("a tap in RSVP's paused text: the last word of a sentence, the first word, a word 50 into a long sentence", async ({
		page,
	}) => {
		await open(page);
		await hold(page);
		await playFromHere(page);
		await expect(pausedText(page)).toBeVisible();
		// The last word of the first sentence goes to that sentence's start.
		await tapWord(page, pausedText(page), "a3");
		await expect(nowIn(pausedText(page))).toHaveText("a1");
		// The last word of the text goes to the start of the last sentence.
		await tapWord(page, pausedText(page), "e3");
		await expect(nowIn(pausedText(page))).toHaveText("e1");
		// A tap does not play, and a word far into a long sentence goes to its start,
		// not 40 words back: the tap names a sentence.
		await tapWord(page, pausedText(page), "d50");
		await expect(nowIn(pausedText(page))).toHaveText("d1");
		await expect(playButton(page)).toBeVisible();
	});

	test("after a tap, Play starts on the tapped sentence however long the wait", async ({
		page,
	}) => {
		await open(page);
		const stopped = await hold(page);
		await playFromHere(page);
		await expect(pausedText(page)).toBeVisible();
		await tapWord(page, pausedText(page), "b7");
		await expect(nowIn(pausedText(page))).toHaveText("b1");
		await page.clock.pauseAt(stopped + 600_000);
		await playFromHere(page);
		await expect(nowIn(pausedText(page))).toHaveText("b1");
	});
});
