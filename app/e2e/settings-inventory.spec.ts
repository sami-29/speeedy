import { expect, type Locator, type Page, test } from "@playwright/test";
import { planSnapshot } from "@speeedy/contracts";
import { fakeApi } from "./fake-api.ts";
import { settings } from "./settings-panel.ts";
import { saveTheme } from "./theme.ts";

async function read(page: Page) {
	await fakeApi(page, "/api/plan", [
		200,
		planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
	]);
	await page.goto("/reader");
	await page
		.getByRole("textbox", { name: "Text to read" })
		.fill("One two three. Four five six. ".repeat(30));
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

// Count each named choice separately, including the buttons beside a value.
async function visible(
	root: Locator,
	role: Parameters<Locator["getByRole"]>[0],
	...names: string[]
) {
	for (const name of names) {
		await expect(root.getByRole(role, { name, exact: true })).toBeVisible();
	}
}

for (const mode of ["RSVP", "Pacer", "Ticker", "Listen"]) {
	test(`settings inventory in ${mode}`, async ({ page }) => {
		await read(page);
		const switcher = page.getByTestId("reader-strip");
		await switcher.getByRole("button", { name: mode, exact: true }).click();
		const panel = await settings(page);
		await visible(switcher, "button", "RSVP", "Pacer", "Ticker", "Listen");
		const check = (name: string) =>
			panel.getByRole("checkbox", { name, exact: true }).check();
		const number = async (name: string, unit = "") => {
			await visible(panel, "spinbutton", name + unit);
			await visible(panel, "button", "Decrease " + name, "Increase " + name);
		};
		await visible(panel, "combobox", "Font");
		await visible(
			panel,
			"checkbox",
			"Dyslexia font",
			"Progress bar",
			"Keyboard hints",
			"Focus when I press Play",
			"Offer Check yourself",
			"Remove citations",
			"Back to the sentence",
			"Show what else the maker of Speeedy is working on",
		);
		await number("Text size", " %");
		await number("Letter spacing", " em");
		if (mode !== "Listen") {
			await visible(
				panel,
				"button",
				"Study 100 to 199",
				"Read 200 to 349",
				"Skim 350 and up",
				"Steady (no pauses)",
				"Fewer words per flash",
				"More words per flash",
			);
			await visible(panel, "status", "Words per flash");
			await check("Pause on punctuation");
			await number("Sentence pause", " ×");
			await number("Paragraph pause", " ×");
			await visible(
				panel,
				"checkbox",
				"Smart speed",
				"Comma pause",
				"Pause after an aside",
				"Tick on each word",
			);
			await check("Speed ramp");
			await number("Target speed", " WPM");
			await number("Ramp length", " words");
			await number("Rewind step", " words");
		}
		if (mode === "RSVP") {
			await visible(
				panel,
				"checkbox",
				"Start countdown",
				"Bionic emphasis",
				"Fade words in",
				"Colour the ORP",
				"Guide marks",
				"Hide trailing punctuation",
			);
			await visible(
				panel,
				"radio",
				"Early",
				"Balanced",
				"Late",
				"The word",
				"Its sentence",
				"The full text",
			);
			await check("Peripheral context");
			await number("Words each side");
			await check("Colour quotes");
			await check("Colour asides");
			await visible(
				panel,
				"textbox",
				"Quote colour",
				"Aside colour",
				"ORP colour",
			);
			await visible(
				panel,
				"button",
				"Theme colour for quotes",
				"Theme colour for asides",
				"Theme colour for the ORP",
			);
			await number("Font weight");
			await number("ORP offset", " %");
		}
		await check("Pomodoro timer");
		await visible(panel, "checkbox", "Show the timer");
		for (const name of ["Focus", "Break", "Long break"])
			await number(name, " min");
		await number("Rounds");
		await visible(panel, "radio", "None", "Peach", "Mint", "Parchment");
		await panel.getByRole("radio", { name: "Mint" }).check();
		await number("Intensity", " %");

		await visible(panel, "checkbox", "Mute all sounds", "Interface sounds");
		await visible(panel, "status", "Effects volume", "Ambient volume");
		await visible(
			panel,
			"button",
			"Quieter effects",
			"Louder effects",
			"Quieter ambient noise",
			"Louder ambient noise",
		);
		await panel
			.getByText("Sound Set, Ambient Beds and tick pitch", { exact: true })
			.click();
		await panel.getByText("Achievement unlock", { exact: true }).click();
		const sounds = [
			"Speeedy",
			"Soft pop",
			"Woodblock",
			"Typewriter",
			"Glass",
			"Fifth",
			"Small bell",
			"Three up",
			"Set blips",
		];
		const beds = [
			"White noise",
			"Pink noise",
			"Brown noise",
			"Rain",
			"Café",
			"Fire",
		];
		await visible(panel, "radio", ...sounds);
		await visible(panel, "checkbox", ...beds, "Tick the sweep");
		await visible(
			panel,
			"button",
			...[...sounds, ...beds].map((name) => "Preview " + name),
		);
		if (mode === "Listen") {
			await visible(panel, "status", "Voice volume");
			await visible(panel, "button", "Quieter voice", "Louder voice");
		} else {
			await visible(panel, "status", "Tick pitch");
			await visible(panel, "button", "Lower tick", "Higher tick");
		}
		await visible(
			panel,
			"checkbox",
			"Pacing",
			"Display & Words",
			"Sound",
			"Reading Mode & WPM",
		);
		await panel.getByRole("textbox", { name: "Preset name" }).fill("Test");
		await panel.getByRole("button", { name: "Save current settings" }).click();
		await visible(panel, "button", "Apply Test", "Delete Test");
		await panel.getByRole("button", { name: "Rename Test" }).click();
		await visible(panel, "textbox", "Rename Test");
		await visible(panel, "button", "Save name", "Cancel");
		await visible(panel, "link", "Open Speeedy Classic");
		await panel.getByRole("button", { name: "Reset all settings" }).click();
		await visible(
			page.getByRole("dialog"),
			"button",
			"Cancel",
			"Reset settings",
		);
	});
}

test("disclosures keep focus, leave playback alone and remember only valid choices", async ({
	page,
}) => {
	await read(page);
	const open = () =>
		page.getByRole("button", { name: "Settings", exact: true }).click();
	const panel = page.getByTestId("settings-panel");
	const quick = panel.getByRole("button", {
		name: "Quick settings",
		exact: true,
	});
	const pacing = panel.getByRole("button", { name: "Pacing", exact: true });
	for (const value of [
		"{",
		JSON.stringify({ quick: "false", pacing: 1, old: true }),
	]) {
		await page.evaluate(
			(raw) => localStorage.setItem("speeedy.settings.groups", raw),
			value,
		);
		await page.reload();
		await open();
		await expect(quick).toHaveAttribute("aria-expanded", "true");
		await expect(panel.locator("h3 button[aria-expanded=true]")).toHaveCount(1);
		await page.keyboard.press("Escape");
	}
	await open();
	await page.keyboard.press("Tab");
	await expect(quick).toBeFocused();
	await page.keyboard.press("Space");
	await page.keyboard.press("Tab");
	await expect(pacing).toBeFocused();
	await page.keyboard.press("Enter");
	await page.keyboard.press("ArrowRight");
	await expect(page.getByTestId("word")).toHaveText("One");
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();
	await page.reload();
	await open();
	await expect(pacing).toHaveAttribute("aria-expanded", "true");
	await expect(quick).toHaveAttribute("aria-expanded", "false");
	await panel
		.getByRole("button", { name: "Pause on punctuation in Quick settings" })
		.click();
	await expect(
		panel.getByRole("checkbox", { name: "Pause on punctuation" }),
	).toBeFocused();
});

for (const theme of ["speeedy", "cozy", "editorial"] as const) {
	test(`short sheet and keyboard access in ${theme}`, async ({ page }) => {
		await saveTheme(page, theme, "light");
		await page.setViewportSize({ width: 390, height: 844 });
		await read(page);
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		const sheet = page.getByTestId("settings-panel");
		await page.evaluate(() => document.fonts.ready);
		expect(await sheet.evaluate((el) => el.scrollHeight)).toBeLessThanOrEqual(
			2 * 844,
		);
		for (const [width, height] of [
			[390, 844],
			[320, 568],
		] as const) {
			await page.setViewportSize({ width, height });
			await expect(
				sheet.getByRole("heading", { name: "Reading Mode" }),
			).toHaveCount(0);
			const modes = page.getByRole("group", {
				name: "Reading Mode",
				exact: true,
			});
			await modes.getByRole("button", { name: "Pacer" }).click();
			await page.keyboard.press("Shift+Tab");
			const rsvp = modes.getByRole("button", { name: "RSVP" });
			await expect(rsvp).toBeFocused();
			await page.keyboard.press("Space");
			await expect(rsvp).toHaveAttribute("aria-pressed", "true");
			await expect(sheet).toBeVisible();
		}
		await sheet.getByRole("button", { name: "Change Theme" }).press("Enter");
		await page.keyboard.press("Tab");
		await expect(
			page.getByRole("radio", { checked: true }).first(),
		).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(sheet).toBeVisible();
		await settings(page);
		await sheet
			.getByText("Sound Set, Ambient Beds and tick pitch", { exact: true })
			.click();
		await sheet.getByText("Achievement unlock", { exact: true }).click();
		expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
			0,
		);
	});
}

test("where the settings cover the Reading Modes, they hold them", async ({
	page,
}) => {
	// A sideways phone with its keyboard up, as while naming a Preset.
	await page.setViewportSize({ width: 844, height: 170 });
	await read(page);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const sheet = page.getByTestId("settings-panel");
	const heading = sheet.getByRole("button", {
		name: "Reading Mode",
		exact: true,
	});
	await expect(heading).toBeVisible();
	for (const top of [0, 200, 0]) {
		await page.evaluate((y) => window.scrollTo(0, y), top);
		await page.evaluate(
			() =>
				new Promise((done) =>
					requestAnimationFrame(() => requestAnimationFrame(done)),
				),
		);
		await expect(heading).toBeVisible();
	}
	await heading.click();
	const pacer = sheet.getByRole("button", { name: "Pacer", exact: true });
	await pacer.click();
	await expect(pacer).toHaveAttribute("aria-pressed", "true");
	await expect(pacer).toBeFocused();

	await page.setViewportSize({ width: 390, height: 844 });
	await expect(heading).toHaveCount(0);
	await expect(
		sheet.getByRole("button", { name: "Close settings" }),
	).toBeFocused();
});

test("two tabs keep each other's open groups, and find in page opens one", async ({
	page,
	context,
}) => {
	await read(page);
	const other = await context.newPage();
	// The second tab opens on the text the first one saved.
	await other.goto("/reader");
	for (const [tab, name] of [
		[page, "Words"],
		[other, "Comfort"],
	] as const) {
		await tab.getByRole("button", { name: "Settings", exact: true }).click();
		await tab
			.getByTestId("settings-panel")
			.getByRole("button", { name, exact: true })
			.click();
	}
	const saved = await page.evaluate(() =>
		localStorage.getItem("speeedy.settings.groups"),
	);
	expect(JSON.parse(saved ?? "")).toEqual({ words: true, comfort: true });

	const display = page.locator("#settings-display");
	await expect(display).toHaveAttribute("hidden", "until-found");
	await display.dispatchEvent("beforematch");
	await expect(
		page.getByRole("button", { name: "Display", exact: true }),
	).toHaveAttribute("aria-expanded", "true");
});
