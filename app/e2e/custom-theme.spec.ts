import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { planSnapshot } from "@speeedy/contracts";
import { fakeApi } from "./fake-api.ts";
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
		editor.getByRole("button", { name: "Close Theme editor" }),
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
	await expect(editor.getByText(/Darkened/)).toHaveText(
		/Darkened.*#[0-9a-f]{6}/i,
	);
	await editor.getByRole("button", { name: "Reset Text" }).click();
	await expect(editor.getByLabel("Text hex")).toHaveValue("#111111");
	await editor.getByRole("button", { name: "Dark" }).click();
	await expect(editor.getByLabel("Background hex")).toHaveValue("#111314");
	await editor.getByLabel("Text hex").fill("#000000");
	await expect(editor.getByText(/Lightened/)).toHaveText(
		/Lightened.*#[0-9a-f]{6}/i,
	);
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
			await editor.getByRole("button", { name: "Close Theme editor" }).click();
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
		if (width !== 1440) {
			await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
			const footer = await page.locator("footer").last().boundingBox();
			expect(footer && footer.y + footer.height).toBeLessThan(423);
		}
		if (width !== 320) {
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
		}
	});
}

const plus = planSnapshot({ entitlement: { plan: "plus", status: "active" } });

test("save, reload offline, switch, preview, edit, then use and delete after Plus ends", async ({
	page,
	context,
}) => {
	await fakeApi(page, "/api/plan", [200, plus]);
	await page.goto("/library");
	const editor = await open(page);
	await editor.getByLabel("Start from").selectOption("cozy");
	await editor.getByLabel("Background hex").fill("#fffbee");
	await editor.getByLabel("Theme name").fill("  Linen  ");
	await editor.getByRole("button", { name: "Save" }).click();
	await expect(editor).toHaveCount(0);
	const bar = page.locator('meta[name="theme-color"]');
	await expect(bar).toHaveAttribute("content", "#fffbee");
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
	await context.setOffline(true);
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-hydrated", "");
	await expect(bar).toHaveAttribute("content", "#fffbee");
	await context.setOffline(false);
	await toggle(page).click();
	const menu = page.locator("#theme-picker");
	await expect(menu.getByRole("radio", { name: "Linen" })).toBeChecked();
	await menu.getByRole("radio", { name: "Speeedy" }).check();
	await page.keyboard.press("Escape");
	await expect(bar).toHaveAttribute("content", "#f3f3f8");
	for (const key of ["Escape", "Enter"]) {
		await page.keyboard.press("Control+Shift+P");
		await page.keyboard.type("linen");
		await expect(
			page.getByRole("option", { name: /Theme: Linen/ }),
		).toBeVisible();
		await expect(bar).toHaveAttribute("content", "#fffbee");
		await page.keyboard.press(key);
		await expect(bar).toHaveAttribute(
			"content",
			key === "Escape" ? "#f3f3f8" : "#fffbee",
		);
	}
	await toggle(page).click();
	await menu.getByRole("button", { name: "Edit Linen" }).click();
	const editing = page.getByRole("complementary", { name: "Edit Theme" });
	await expect(editing.getByLabel("Background hex")).toHaveValue("#fffbee");
	await editing.getByLabel("Background hex").fill("#ddffee");
	await editing.getByLabel("Theme name").fill("Mint");
	await editing.getByRole("button", { name: "Save" }).click();
	await expect(editing).toHaveCount(0);
	await fakeApi(page, "/api/plan", [
		200,
		planSnapshot({ entitlement: { plan: "plus", status: "ended" } }),
	]);
	await toggle(page).click();
	const edit = menu.getByRole("button", { name: "Edit Mint" });
	await expect(edit).toBeDisabled();
	await expect(edit).toHaveAccessibleDescription("Plus");
	await menu.getByRole("radio", { name: "Cozy" }).check();
	await expect(bar).toHaveAttribute("content", "#dce6de");
	await menu.getByRole("radio", { name: "Mint" }).check();
	await expect(bar).toHaveAttribute("content", "#ddffee");
	await settled(page);
	const results = await new AxeBuilder({ page })
		.include("#theme-picker")
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
		.analyze();
	expect(results.violations).toEqual([]);
	await menu.getByRole("button", { name: "Delete Mint" }).click();
	await expect(menu.getByText("Yours")).toHaveCount(0);
	await expect(menu.getByRole("radio", { name: "Cozy" })).toBeChecked();
	await expect(bar).toHaveAttribute("content", "#dce6de");
});

for (const android of [true, false]) {
	test(`free preview shows the Plus save option on ${android ? "Android" : "the web"}`, async ({
		page,
	}) => {
		await fakeApi(page, "/api/plan", [200, planSnapshot(null)]);
		await page.goto(android ? "/library?ref=twa" : "/library");
		const editor = await open(page);
		await expect(
			editor.getByRole("button", { name: /Save.*Plus/ }),
		).toBeDisabled();
		const links = editor.getByRole("link");
		if (android) {
			await expect(links).toHaveCount(0);
			await expect(
				editor.getByText("Plus is sold on the web, at speeedy.app."),
			).toBeVisible();
		} else {
			await expect(links).toHaveCount(1);
			await expect(links).toHaveAttribute("href", "/plus");
		}
	});
}

test("a failed plan check leaves the name and colours ready to save on retry", async ({
	page,
}) => {
	await fakeApi(page, "/api/plan", [503, {}]);
	await page.goto("/library");
	const editor = await open(page);
	await editor.getByLabel("Theme name").fill("Linen");
	await editor.getByLabel("Background hex").fill("#fffbee");
	await expect(
		editor.getByText(/Connect to the internet to save/),
	).toBeVisible();
	await fakeApi(page, "/api/plan", [200, plus]);
	await editor.getByRole("button", { name: "Try again" }).click();
	await editor.getByRole("button", { name: "Save" }).click();
	await expect(editor).toHaveCount(0);
	await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
		"content",
		"#fffbee",
	);
});

type Sent = { event: string; properties: Record<string, unknown> };

/** The Custom Theme events the page posts to /api/e, in the order they arrive. */
async function themeEvents(page: Page) {
	const sent: Sent[] = [];
	await page.route("**/api/e", async (route) => {
		const body = route.request().postDataJSON() as { events: Sent[] };
		sent.push(...body.events.filter((e) => e.event.startsWith("theme_")));
		await route.fulfill({ status: 204 });
	});
	return sent;
}
const names = (sent: Sent[]) => sent.map((e) => e.event);

test("the editor opening and a theme saving are counted, a refused save is not, and nothing says which colours", async ({
	page,
}) => {
	const sent = await themeEvents(page);
	await fakeApi(page, "/api/plan", [200, plus]);
	await page.goto("/library");
	const editor = await open(page);
	await editor.getByLabel("Start from").selectOption("cozy");
	await editor.getByLabel("Background hex").fill("#fffbee");
	await editor.getByRole("button", { name: "Save" }).click();
	await expect(editor.getByText("Give the Theme a name.")).toBeVisible();
	await editor.getByLabel("Theme name").fill("Linen");
	await editor.getByRole("button", { name: "Save" }).click();
	await expect(editor).toHaveCount(0);
	const again = await open(page);
	await again.getByLabel("Theme name").fill("linen");
	await again.getByRole("button", { name: "Save" }).click();
	await expect(again.getByText("Another Theme has that name.")).toBeVisible();
	await again.getByLabel("Theme name").fill("Sage");
	await again.getByRole("button", { name: "Save" }).click();
	await expect(again).toHaveCount(0);
	await expect
		.poll(() => names(sent), { timeout: 10_000 })
		.toEqual([
			"theme_editor_opened",
			"theme_saved",
			"theme_editor_opened",
			"theme_saved",
		]);
	for (const { properties } of sent) {
		expect(
			Object.keys(properties).filter((key) => !key.startsWith("exp_")),
		).toEqual([]);
	}
	expect(JSON.stringify(sent)).not.toMatch(/linen|sage|fffbee|cozy/i);
});

test("opening the editor without Plus is counted, and Cancel sends nothing more", async ({
	page,
}) => {
	const sent = await themeEvents(page);
	await fakeApi(page, "/api/plan", [200, planSnapshot(null)]);
	await page.goto("/library");
	const editor = await open(page);
	await editor.getByRole("button", { name: "Cancel" }).click();
	await expect(editor).toHaveCount(0);
	await open(page);
	await expect
		.poll(() => names(sent), { timeout: 10_000 })
		.toEqual(["theme_editor_opened", "theme_editor_opened"]);
});

/** Saved themes on the device before the page's own scripts run, as an earlier visit left them. */
async function holdThemes(page: Page, names: string[]) {
	await page.addInitScript((list) => {
		if (localStorage.getItem("speeedy.customThemes")) return;
		localStorage.setItem(
			"speeedy.customThemes",
			JSON.stringify({
				saved: list.map((name, n) => ({
					id: `held-${n}`,
					name,
					family: "cozy",
					picks: { light: { paper: "#fffbee" }, dark: {} },
				})),
			}),
		);
	}, names);
}

test("the sample's button wears the Buttons colour", async ({ page }) => {
	await saveTheme(page, "editorial", "light");
	await page.goto("/library");
	const editor = await open(page);
	await editor.getByLabel("Buttons", { exact: true }).fill("#332277");
	await expect(editor.getByRole("button", { name: "Next word" })).toHaveCSS(
		"background-color",
		"rgb(51, 34, 119)",
	);
});

test("a theme deleted while it was edited saves as a new theme with the same name and colours", async ({
	page,
}) => {
	await fakeApi(page, "/api/plan", [200, plus]);
	await holdThemes(page, ["Linen"]);
	await page.goto("/library");
	await expect(page.locator("html")).toHaveAttribute("data-hydrated", "");
	await toggle(page).click();
	await page.getByRole("button", { name: "Edit Linen" }).click();
	const editor = page.getByRole("complementary", { name: "Edit Theme" });
	await editor.getByLabel("Background hex").fill("#ddffee");
	// Another tab, or a Sync pass, deletes it.
	await page.evaluate(() =>
		localStorage.setItem("speeedy.customThemes", '{"saved":[]}'),
	);
	await editor.getByRole("button", { name: "Save" }).click();
	await expect(
		page.getByText(
			/deleted elsewhere\. Save again to keep these colours as a new Theme/,
		),
	).toBeVisible();
	await expect(page.getByLabel("Theme name")).toHaveValue("Linen");
	await expect(page.getByLabel("Background hex")).toHaveValue("#ddffee");
	await page.getByRole("button", { name: "Save" }).click();
	await expect(page.getByRole("complementary")).toHaveCount(0);
	await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
		"content",
		"#ddffee",
	);
	const saved = await page.evaluate(
		() =>
			JSON.parse(localStorage.getItem("speeedy.customThemes") ?? "{}")
				.saved as {
				id: string;
				name: string;
			}[],
	);
	expect(saved.map((each) => each.name)).toEqual(["Linen"]);
	expect(saved[0]?.id).not.toBe("held-0");
});

test("while the editor is open, the palette's highlights leave it be, and a choice closes it as Cancel does", async ({
	page,
}) => {
	await saveTheme(page, "editorial", "light");
	await page.goto("/library");
	const editor = await open(page);
	await editor.getByLabel("Background hex").fill("#669988");
	const bar = page.locator('meta[name="theme-color"]');
	await expect(bar).toHaveAttribute("content", "#669988");
	// The draft's own notes: its Buttons and You are here are darkened on this Background.
	const notes = editor.getByText(/Darkened|Lightened/);
	await expect(notes).toHaveText([/Darkened/, /Darkened/]);
	await page.keyboard.press("Control+Shift+P");
	await page.keyboard.type("theme: cozy");
	await expect(page.getByRole("option", { name: /Theme: Cozy/ })).toBeVisible();
	await expect(bar).toHaveAttribute("content", "#669988");
	await expect(page.locator("html")).toHaveAttribute("data-theme", "editorial");
	await expect(notes).toHaveText([/Darkened/, /Darkened/]);
	await page.keyboard.press("Enter");
	await expect(editor).toHaveCount(0);
	await expect(page.locator("html")).toHaveAttribute("data-theme", "cozy");
	await expect(bar).toHaveAttribute("content", "#dce6de");
	const again = await open(page);
	await again.getByLabel("Background hex").fill("#669988");
	await toggle(page).click();
	await page
		.locator("#theme-picker")
		.getByRole("radio", { name: "Dark", exact: true })
		.check();
	await expect(again).toHaveCount(0);
	await expect(page.locator("html")).toHaveAttribute("data-scheme", "dark");
});

test("another tab's saves and deletes show in this tab's menu", async ({
	page,
	context,
}) => {
	await fakeApi(page, "/api/plan", [200, plus]);
	const other = await context.newPage();
	await fakeApi(other, "/api/plan", [200, plus]);
	await other.goto("/library");
	await expect(other.locator("html")).toHaveAttribute("data-hydrated", "");
	await page.goto("/library");
	const editor = await open(page);
	await editor.getByLabel("Theme name").fill("Mint");
	await editor.getByRole("button", { name: "Save" }).click();
	await expect(editor).toHaveCount(0);
	await toggle(other).click();
	const menu = other.locator("#theme-picker");
	await expect(menu.getByRole("radio", { name: "Mint" })).toBeVisible();
	await other.keyboard.press("Escape");
	await toggle(page).click();
	await page.getByRole("button", { name: "Delete Mint" }).click();
	await toggle(other).click();
	await expect(menu.getByRole("radio", { name: "Mint" })).toHaveCount(0);
});

test("by keyboard, Edit stays reachable without Plus, and a delete moves focus on and says so", async ({
	page,
}) => {
	await fakeApi(page, "/api/plan", [
		200,
		planSnapshot({ entitlement: { plan: "plus", status: "ended" } }),
	]);
	await holdThemes(page, ["Linen", "Sky"]);
	await page.goto("/library");
	await expect(page.locator("html")).toHaveAttribute("data-hydrated", "");
	await toggle(page).click();
	const menu = page.locator("#theme-picker");
	const edit = menu.getByRole("button", { name: "Edit Linen" });
	await expect(edit).toHaveAttribute("aria-disabled", "true");
	await edit.focus();
	await expect(edit).toBeFocused();
	await expect(edit).toHaveAccessibleDescription("Plus");
	await page.keyboard.press("Enter");
	await expect(page.getByRole("complementary")).toHaveCount(0);
	await menu.getByRole("button", { name: "Delete Linen" }).click();
	await expect(menu.getByRole("status")).toHaveText("Deleted Linen.");
	await expect(menu.getByRole("button", { name: "Delete Sky" })).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(menu.getByRole("status")).toHaveText("Deleted Sky.");
	await expect(
		menu.getByRole("button", { name: "Make your own" }),
	).toBeFocused();
});
