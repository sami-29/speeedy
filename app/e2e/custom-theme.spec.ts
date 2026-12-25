import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { settings } from "./settings-panel.ts";
import { saveTheme } from "./theme.ts";

const toggle = (page: Page) =>
	page.getByRole("button", { name: "Theme", exact: true });
async function open(page: Page) {
	await expect(page.locator("html")).toHaveAttribute("data-hydrated", "");
	await toggle(page).click();
	await page.getByRole("button", { name: "Make your own" }).click();
	const editor = page.getByRole("complementary", { name: "Make your own" });
	await expect(
		editor.getByRole("button", { name: "Close theme editor" }),
	).toBeFocused();
	return editor;
}

function colours(page: Page) {
	return page.evaluate(() => {
		const root = document.documentElement;
		const style = getComputedStyle(root);
		const token = (name: string) =>
			style.getPropertyValue(`--color-${name}`).trim();
		return {
			family: root.dataset.theme,
			side: root.dataset.scheme,
			paper: style.backgroundColor,
			ink: getComputedStyle(document.body).color,
			accent: token("accent"),
			red: token("red"),
			tint: style.getPropertyValue("--tint-max"),
			bar: document
				.querySelector('meta[name="theme-color"]')
				?.getAttribute("content"),
			saved: [
				localStorage.getItem("speeedy.theme"),
				localStorage.getItem("speeedy.appearance"),
			],
		};
	});
}

test("try all four colours, switch sides and starting Theme, then cancel", async ({
	page,
}) => {
	await saveTheme(page, "cozy", "dark");
	await page.goto("/library");
	await settled(page);
	const before = await colours(page);
	const editor = await open(page);
	await editor.getByRole("button", { name: "Light" }).click();
	await editor.getByLabel("Background hex").fill("#fffbee");
	await editor.getByLabel("Text hex").fill("#112233");
	await editor.getByLabel("Buttons", { exact: true }).fill("#332277");
	await editor.getByLabel("You are here hex").fill("#a01122");
	await editor.getByLabel("Start from").selectOption("editorial");
	const after = await colours(page);
	expect(after).toMatchObject({
		family: "editorial",
		side: "light",
		paper: "rgb(255, 251, 238)",
		ink: "rgb(17, 34, 51)",
		accent: "#332277",
		red: "#a01122",
		bar: "#fffbee",
		saved: before.saved,
	});
	await editor.getByLabel("Text hex").fill("#1z");
	await expect(editor.getByText(/six digits/)).toBeVisible();
	expect(await colours(page)).toEqual(after);
	await editor.getByLabel("Text hex").fill("#ffffff");
	await expect(editor.getByText(/Darkened/)).toBeVisible();
	await editor.getByRole("button", { name: "Reset Text" }).click();
	await expect(editor.getByLabel("Text hex")).toHaveValue("#111111");
	await editor.getByRole("button", { name: "Dark" }).click();
	await expect(editor.getByLabel("Background hex")).toHaveValue("#111314");
	await editor.getByLabel("Text hex").fill("#000000");
	await expect(editor.getByText(/Lightened/)).toBeVisible();
	await editor.getByRole("button", { name: "Light" }).click();
	await expect(editor.getByLabel("Background hex")).toHaveValue("#fffbee");
	await editor.getByRole("button", { name: "Cancel" }).click();
	await expect(toggle(page)).toBeFocused();
	expect(await colours(page)).toEqual(before);
});

test("Escape and close restore Match system, and a public page drops the draft", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto("/library");
	await settled(page);
	const before = await colours(page);
	for (const action of ["escape", "close", "navigate"]) {
		const editor = await open(page);
		await editor.getByRole("button", { name: "Light" }).click();
		await editor.getByLabel("Background hex").fill("#669988");
		if (action === "escape") await page.keyboard.press("Escape");
		else if (action === "close")
			await editor.getByRole("button", { name: "Close theme editor" }).click();
		else {
			await page
				.getByRole("navigation")
				.getByRole("link", { name: "Plus", exact: true })
				.click();
			await expect(page.locator("html")).toHaveAttribute(
				"data-theme",
				"editorial",
			);
			expect(await colours(page)).toMatchObject({
				side: "light",
				bar: "#eff1f1",
				paper: "rgb(239, 241, 241)",
			});
			await page.goBack();
			await expect(toggle(page)).toBeVisible();
		}
		await expect(editor).toHaveCount(0);
		expect(await colours(page)).toEqual(before);
	}
	await page.emulateMedia({ colorScheme: "light" });
	await expect(page.locator("html")).toHaveAttribute("data-scheme", "light");
});

test("opening pauses playback and the settings swatch follows edits while reader colours win", async ({
	page,
}) => {
	await page.goto("/reader");
	await page
		.getByLabel("Text to read")
		.fill('Reading "quietly" (every evening). '.repeat(80));
	await page.getByRole("button", { name: "Start", exact: true }).click();
	const play = page.getByRole("button", { name: "Play", exact: true });
	await play.click();
	await expect(
		page.getByRole("button", { name: "Pause", exact: true }),
	).toBeVisible();
	await open(page);
	await expect(play).toBeVisible();
	await page.keyboard.press("Escape");
	const panel = await settings(page);
	await panel.getByLabel("Colour quotes", { exact: true }).check();
	await panel.getByLabel("Quote colour").fill("#116611");
	await panel.getByLabel("Colour asides", { exact: true }).check();
	await panel.getByLabel("Aside colour").fill("#661166");
	await panel.getByRole("radio", { name: "Mint" }).check();
	const editor = await open(page);
	await editor.getByLabel("Background hex").fill("#ffffff");
	await editor.getByLabel("You are here hex").fill("#941122");
	await expect(panel.getByLabel("ORP colour")).toHaveValue("#941122");
	const stage = page.getByTestId("stage");
	await expect(stage).toHaveCSS("--aid-quote", "#116611");
	await expect(stage).toHaveCSS("--aid-aside", "#661166");
	await page.keyboard.press("Escape");
	await panel.getByLabel("ORP colour").fill("#0055aa");
	const reopened = await open(page);
	await reopened.getByLabel("You are here hex").fill("#941122");
	await expect(stage).toHaveCSS("--aid-pivot", "#0055aa");
});

for (const width of [320, 390, 1440]) {
	test(`editor at ${width}px fits the viewport and remains accessible`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 844 });
		await page.goto("/library");
		const editor = await open(page);
		await editor.getByLabel("Background hex").fill("#fffbee");
		await editor.getByLabel("Text hex").fill("#ffffff");
		await settled(page);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		expect(await editor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
			0,
		);
		const box = await editor.boundingBox();
		expect(box?.height).toBe(width === 1440 ? 844 : 422);
		if (width !== 320) {
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
		}
	});
}
