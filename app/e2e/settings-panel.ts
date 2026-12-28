import { expect, type Page } from "@playwright/test";

/** The settings panel, opened from its button if it is closed. */
export async function settings(page: Page, group?: string) {
	const panel = page.getByTestId("settings-panel");
	if (!(await panel.isVisible())) {
		await page.getByRole("button", { name: "Settings", exact: true }).click();
	}
	await expect(panel).toBeVisible();
	// Opens the named group, or every group when none is named. The disclosures nested
	// inside Audio stay as they are.
	const headings = panel.getByRole("heading", {
		level: 3,
		name: group,
		exact: true,
	});
	await expect(headings.first()).toBeVisible();
	await headings
		.getByRole("button", { expanded: false })
		.evaluateAll((buttons) => {
			for (const button of buttons) (button as HTMLButtonElement).click();
		});
	await expect(headings.getByRole("button", { expanded: false })).toHaveCount(
		0,
	);
	return panel;
}
