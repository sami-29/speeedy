import { expect, type Page } from "@playwright/test";

export type Family = "speeedy" | "editorial" | "cozy";
export type Saved = "system" | "light" | "dark";

/**
 * Saves a Theme and appearance before the page's own scripts run, as a reader's earlier
 * choice would be. Public pages ignore it: they stay in Editorial light.
 */
export async function saveTheme(
	page: Page,
	family: Family,
	appearance: Saved,
): Promise<void> {
	await page.addInitScript(
		([theme, scheme]) => {
			localStorage.setItem("speeedy.theme", theme);
			localStorage.setItem("speeedy.appearance", scheme);
		},
		[family, appearance] as const,
	);
}

/** Opens the Theme menu, picks a theme and/or light or dark, and closes it. */
export async function chooseTheme(
	page: Page,
	choice: {
		theme?: "Speeedy" | "Editorial (experimental)" | "Cozy";
		appearance?: "Match system" | "Light" | "Dark";
	},
): Promise<void> {
	const toggle = page.getByRole("button", { name: "Theme", exact: true });
	// A phone's reader has no header: its settings open the same menu.
	const panel = page.getByTestId("settings-panel");
	const settings = page.getByRole("button", { name: "Settings", exact: true });
	await expect(toggle.or(settings).first()).toBeVisible();
	const inHeader = await toggle.isVisible();
	const panelWasOpen = await panel.isVisible();
	if (inHeader) await toggle.click();
	else {
		if (!panelWasOpen) await settings.click();
		await panel.getByRole("button", { name: "Change Theme" }).click();
	}
	if (choice.theme) {
		await page.getByRole("radio", { name: choice.theme, exact: true }).check();
	}
	if (choice.appearance) {
		await page
			.getByRole("radio", { name: choice.appearance, exact: true })
			.check();
	}
	if (inHeader) await toggle.click();
	else {
		await page.keyboard.press("Escape");
		if (!panelWasOpen)
			await panel.getByRole("button", { name: "Close settings" }).click();
	}
}
