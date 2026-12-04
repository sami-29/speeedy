import type { Page } from "@playwright/test";

export type Family = "speeedy" | "editorial" | "cozy";
export type Saved = "system" | "light" | "dark";

/**
 * Saves a Theme and appearance before the page's own scripts run, as a reader's earlier
 * choice would be. Public pages have no Theme menu; they follow what is saved.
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

/** Opens the header's Theme menu, picks a theme and/or light or dark, and closes it. */
export async function chooseTheme(
	page: Page,
	choice: {
		theme?: "Speeedy" | "Editorial (experimental)" | "Cozy";
		appearance?: "Match system" | "Light" | "Dark";
	},
): Promise<void> {
	const toggle = page.getByRole("button", { name: "Theme", exact: true });
	await toggle.click();
	if (choice.theme) {
		await page.getByRole("radio", { name: choice.theme, exact: true }).check();
	}
	if (choice.appearance) {
		await page
			.getByRole("radio", { name: choice.appearance, exact: true })
			.check();
	}
	await toggle.click();
}
