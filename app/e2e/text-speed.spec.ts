import { deflateRawSync } from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { openHydrated } from "./hydrated.ts";
import { asTable } from "./library-view.ts";
import { settings } from "./settings-panel.ts";

// Each text keeps its own speed (ticket 142): a speed set in one text stays with that text,
// new texts start at the Usual Speed, and "Use for new texts too" makes the open text's speed
// the Usual Speed.

const words = (name: string) =>
	`${name} ${Array.from({ length: 80 }, (_, i) => `w${i}`).join(" ")}.`;
const NOVEL = words("Novel");
const TEXTBOOK = words("Textbook");
const ESSAY = words("Essay");

const payloadFor = (text: string) =>
	`1.${deflateRawSync(Buffer.from(text, "utf8")).toString("base64url")}`;

const speed = (page: Page) => page.getByTestId("wpm");
const controls = (page: Page) => page.getByTestId("controls");
const usualButton = (page: Page) =>
	controls(page).getByRole("button", { name: "Use for new texts too" });

/** Pastes a text in the Library, which opens it paused in the reader. */
async function paste(page: Page, text: string) {
	await page.goto("/library");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

/** Moves the speed by `steps` presses of the slider's arrow keys (10 WPM each). */
async function nudge(page: Page, steps: number) {
	const slider = page.getByRole("slider", { name: "Reading speed" });
	await slider.focus();
	for (let i = 0; i < Math.abs(steps); i++)
		await slider.press(steps > 0 ? "ArrowUp" : "ArrowDown");
}

/** Back to the Library, and the text named `title` opened from its row. */
async function reopen(page: Page, title: string) {
	if (page.url().includes("/reader"))
		await page.getByRole("button", { name: "New text", exact: true }).click();
	await expect(page).toHaveURL(/\/library/);
	await page
		.getByRole("button", { name: new RegExp(`^Read ${title}`) })
		.click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

test.beforeEach(async ({ page }) => {
	await asTable(page);
});

test("two texts keep two speeds, and a new text starts at the Usual Speed", async ({
	page,
}) => {
	await paste(page, NOVEL);
	await expect(speed(page)).toHaveText("250 WPM");
	await expect(usualButton(page)).toHaveCount(0);
	await nudge(page, 5);
	await expect(speed(page)).toHaveText("300 WPM");
	await expect(usualButton(page)).toBeVisible();

	await page.getByRole("button", { name: "New text", exact: true }).click();
	await paste(page, TEXTBOOK);
	await expect(speed(page)).toHaveText("250 WPM");
	await nudge(page, -5);
	await expect(speed(page)).toHaveText("200 WPM");

	await reopen(page, "Novel");
	await expect(speed(page)).toHaveText("300 WPM");
	await reopen(page, "Textbook");
	await expect(speed(page)).toHaveText("200 WPM");

	// The button makes this text's speed the Usual Speed, says so, and leaves the others.
	await usualButton(page).click();
	await expect(usualButton(page)).toHaveCount(0);
	await expect(
		page
			.getByRole("status")
			.filter({ hasText: "New texts now start at 200 WPM." }),
	).toBeAttached();
	await expect(
		page.getByRole("slider", { name: "Reading speed" }),
	).toBeFocused();
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await paste(page, ESSAY);
	await expect(speed(page)).toHaveText("200 WPM");
	await reopen(page, "Novel");
	await expect(speed(page)).toHaveText("300 WPM");
});

test("a speed change survives the tab closing straight after it", async ({
	page,
}) => {
	await paste(page, NOVEL);
	await nudge(page, 12);
	await expect(speed(page)).toHaveText("370 WPM");
	// No time for the Library write: the change waits on the device and is taken back in.
	await page.reload();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await expect(speed(page)).toHaveText("370 WPM");
});

test("two tabs on two texts don't change each other's speed", async ({
	page,
	context,
}) => {
	await paste(page, NOVEL);
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await paste(page, TEXTBOOK);
	await page.getByRole("button", { name: "New text", exact: true }).click();

	const other = await context.newPage();
	await other.goto("/library");
	await reopen(other, "Textbook");
	await reopen(page, "Novel");
	await nudge(page, 3);
	await nudge(other, -3);
	await expect(speed(page)).toHaveText("280 WPM");
	await expect(speed(other)).toHaveText("220 WPM");
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await other.getByRole("button", { name: "New text", exact: true }).click();
	await reopen(page, "Textbook");
	await expect(speed(page)).toHaveText("220 WPM");
	await reopen(other, "Novel");
	await expect(speed(other)).toHaveText("280 WPM");
});

test("a Preset with a speed changes the open text's speed only", async ({
	page,
}) => {
	await paste(page, NOVEL);
	await nudge(page, 15);
	await expect(speed(page)).toHaveText("400 WPM");
	const panel = await settings(page, "Presets");
	await panel.getByRole("textbox", { name: "Preset name" }).fill("Fast");
	await panel.getByRole("button", { name: "Save current settings" }).click();
	await expect(panel.getByTestId("presets")).toContainText("Fast");
	await page.getByRole("button", { name: "Close settings" }).click();

	await page.getByRole("button", { name: "New text", exact: true }).click();
	await paste(page, TEXTBOOK);
	await expect(speed(page)).toHaveText("250 WPM");
	await (await settings(page, "Presets"))
		.getByRole("button", { name: "Apply Fast" })
		.click();
	await expect(speed(page)).toHaveText("400 WPM");
	await page.getByRole("button", { name: "Close settings" }).click();

	await page.getByRole("button", { name: "New text", exact: true }).click();
	await paste(page, ESSAY);
	await expect(speed(page)).toHaveText("250 WPM");
	await reopen(page, "Textbook");
	await expect(speed(page)).toHaveText("400 WPM");
});

test("a Share Link's speed lasts for the visit, and a change after it stays with the text", async ({
	page,
}) => {
	await page.goto(`/s?wpm=420#${payloadFor(NOVEL)}`);
	await expect(page).toHaveURL(/\/reader$/);
	await expect(speed(page)).toHaveText("420 WPM");
	// The link's speed is not the reader's own: nothing to make the Usual Speed.
	await expect(usualButton(page)).toHaveCount(0);
	await page.getByRole("button", { name: "Reset to yours" }).click();
	await expect(speed(page)).toHaveText("250 WPM");

	await page.goto(`/s?wpm=420#${payloadFor(NOVEL)}`);
	await expect(speed(page)).toHaveText("420 WPM");
	await nudge(page, 1);
	await expect(speed(page)).toHaveText("430 WPM");
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await paste(page, TEXTBOOK);
	await expect(speed(page)).toHaveText("250 WPM");
	await reopen(page, "Novel");
	await expect(speed(page)).toHaveText("430 WPM");
});

test("a text opened from the palette after a Share Link shows no link cue", async ({
	page,
}) => {
	await paste(page, TEXTBOOK);
	await page.goto(`/s?wpm=420#${payloadFor(NOVEL)}`);
	await expect(page).toHaveURL(/\/reader$/);
	await expect(speed(page)).toHaveText("420 WPM");
	await page.keyboard.press("/");
	const dialog = page.getByRole("dialog", { name: "Command palette" });
	await expect(dialog).toBeVisible();
	await page.keyboard.type("Textbook");
	await dialog
		.getByRole("option", { name: /Textbook/ })
		.first()
		.click();
	await expect(page.getByTestId("word")).toHaveText(/Textbook|w\d+/);
	// Its own speed, and the reader's buttons: the link's hint was for the link's text.
	await expect(speed(page)).toHaveText("250 WPM");
	await expect(
		page.getByRole("button", { name: "Reset to yours" }),
	).toHaveCount(0);
	await nudge(page, 1);
	await expect(usualButton(page)).toBeVisible();
});

test("making a Share Link offers the speed of the text being shared", async ({
	page,
}) => {
	await paste(page, NOVEL);
	await nudge(page, -7);
	await expect(speed(page)).toHaveText("180 WPM");
	await page.getByRole("button", { name: "New text", exact: true }).click();

	await page.goto("/s");
	const box = page.getByRole("textbox", { name: "Text to share" });
	await box.fill(TEXTBOOK);
	await expect(page.getByText("Include reading speed (250 WPM)")).toBeVisible();
	await box.fill(NOVEL);
	await expect(page.getByText("Include reading speed (180 WPM)")).toBeVisible();
	await page.getByRole("checkbox", { name: /Include reading speed/ }).check();
	await page.getByRole("button", { name: "Create Share Link" }).click();
	await expect(
		page.getByRole("textbox", { name: "Share Link", exact: true }),
	).toHaveValue(/wpm=180/);
});

test("a Share Link created straight after pasting still carries the text's own speed", async ({
	page,
}) => {
	await paste(page, NOVEL);
	await nudge(page, -7);
	await expect(speed(page)).toHaveText("180 WPM");
	await page.getByRole("button", { name: "New text", exact: true }).click();

	await page.goto("/s");
	await page.getByRole("checkbox", { name: /Include reading speed/ }).check();
	// Created before the 300 ms lookup would have run.
	await page.getByRole("textbox", { name: "Text to share" }).fill(NOVEL);
	await page.getByRole("button", { name: "Create Share Link" }).click();
	await expect(
		page.getByRole("textbox", { name: "Share Link", exact: true }),
	).toHaveValue(/wpm=180/);
});

test("Reset all settings puts back a Usual Speed another tab set", async ({
	page,
	context,
}) => {
	await paste(page, NOVEL);
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await paste(page, TEXTBOOK);
	const other = await context.newPage();
	await other.goto("/library");
	await reopen(other, "Novel");
	await nudge(other, 5);
	await usualButton(other).click();
	await expect(usualButton(other)).toHaveCount(0);

	await settings(page);
	await page.getByRole("button", { name: "Reset all settings" }).click();
	await page.getByRole("button", { name: "Reset settings" }).click();
	await paste(page, ESSAY);
	await expect(speed(page)).toHaveText("250 WPM");
});

test("Set WPM with no text open sets the Usual Speed; in a text, that text's speed", async ({
	page,
}) => {
	await openHydrated(page, "/library");
	// The paste box has the keyboard on the Library, so "/" would type into it.
	await page.keyboard.press("Control+Shift+P");
	const dialog = page.getByRole("dialog");
	await page.keyboard.type("set wpm");
	await page.keyboard.press("Enter");
	const field = dialog.getByRole("textbox");
	await expect(field).toHaveValue("250");
	await field.fill("330");
	await field.press("Enter");
	await expect(dialog).not.toBeVisible();

	await paste(page, NOVEL);
	await expect(speed(page)).toHaveText("330 WPM");
	await page.getByRole("slider", { name: "Reading speed" }).blur();
	await page.keyboard.press("/");
	await page.keyboard.type("set wpm");
	await page.keyboard.press("Enter");
	await dialog.getByRole("textbox").fill("360");
	await dialog.getByRole("textbox").press("Enter");
	await expect(speed(page)).toHaveText("360 WPM");
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await paste(page, TEXTBOOK);
	await expect(speed(page)).toHaveText("330 WPM");
});

for (const [width, height] of [
	[320, 740],
	[390, 844],
	[1280, 800],
	// A sideways phone.
	[844, 390],
] as const) {
	test(`the button fits and passes axe at ${width}x${height}, and at 200% text`, async ({
		page,
	}, testInfo) => {
		await page.setViewportSize({ width, height });
		await paste(page, NOVEL);
		const before = await controls(page).boundingBox();
		await nudge(page, 5);
		// The smallest phone has no room beside the speed: its settings panel has the button.
		const inBar = width > 320;
		if (inBar) await expect(usualButton(page)).toBeVisible();
		else await expect(usualButton(page)).toHaveCount(0);
		// Shown, the button takes no row of its own: the bar stays where it was.
		expect((await controls(page).boundingBox())?.height).toBeCloseTo(
			before?.height ?? 0,
			0,
		);
		const results = await new AxeBuilder({ page })
			.include('[data-testid="controls"]')
			.analyze();
		expect(results.violations).toEqual([]);
		const fits = () =>
			usualButton(page).evaluate((button) => {
				const box = button.getBoundingClientRect();
				return (
					box.left >= 0 &&
					box.right <= document.documentElement.clientWidth &&
					box.bottom <= window.innerHeight
				);
			});
		if (inBar) expect(await fits()).toBe(true);
		await page.screenshot({
			path: testInfo.outputPath(`text-speed-${width}x${height}.png`),
		});
		await page.emulateMedia({ colorScheme: "dark" });
		await page.screenshot({
			path: testInfo.outputPath(`text-speed-${width}x${height}-dark.png`),
		});
		await page.emulateMedia({ colorScheme: "light" });
		await page.evaluate(() => {
			document.documentElement.style.fontSize = "200%";
		});
		await page.screenshot({
			path: testInfo.outputPath(`text-speed-${width}x${height}-200.png`),
		});
		// At 200% text the bar may have no room for it: the settings panel still offers it.
		const panelButton = (await settings(page, "Pacing")).getByRole("button", {
			name: "Use for new texts too",
		});
		await panelButton.scrollIntoViewIfNeeded();
		await expect(panelButton).toBeVisible();
		await page.screenshot({
			path: testInfo.outputPath(`text-speed-${width}x${height}-200-panel.png`),
		});
	});
}
