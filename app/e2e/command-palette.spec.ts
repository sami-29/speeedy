import { expect, test } from "@playwright/test";

test.describe("command palette", () => {
	test("opens with /, toggles a sticky command in place, and closes on Esc", async ({
		page,
	}) => {
		await page.goto("/reader");
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill("alpha beta gamma delta epsilon");
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page.getByTestId("word")).toHaveText(/\S/);

		await page.keyboard.press("/");
		const dialog = page.getByRole("dialog", { name: "Command palette" });
		await expect(dialog).toBeVisible();

		await page.keyboard.type("pause on punctuation");
		const option = dialog.getByRole("option", {
			name: /Pause on punctuation/,
		});
		await expect(option).toBeVisible();
		await expect(option).toHaveAttribute("aria-selected", "true");

		await page.keyboard.press("Enter");
		// Sticky: the palette stays open and its indicator flips to Off.
		await expect(dialog).toBeVisible();
		await expect(option).toContainText("Off");
		const saved = await page.evaluate(() =>
			JSON.parse(localStorage.getItem("speeedy.reader") ?? "{}"),
		);
		expect(saved.punctuationPauses).toBe(false);

		await page.keyboard.press("Escape");
		await expect(dialog).not.toBeVisible();

		// Ctrl+Shift+P opens it too, and a highlighted theme previews live then reverts on Esc.
		await page.keyboard.press("Control+Shift+P");
		await expect(dialog).toBeVisible();
		await page.keyboard.type("editorial");
		await expect(
			dialog.getByRole("option", { name: /Theme: Editorial/ }),
		).toHaveAttribute("aria-selected", "true");
		await expect(page.locator("html")).toHaveAttribute(
			"data-theme",
			"editorial",
		);
		await page.keyboard.press("Escape");
		await expect(dialog).not.toBeVisible();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "speeedy");

		// A subgroup pops on the first Esc and closes on the second.
		await page.keyboard.press("/");
		await page.keyboard.type("all themes");
		await page.keyboard.press("Enter");
		await expect(
			dialog.getByRole("option", { name: /Theme: Speeedy/ }),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(dialog).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(dialog).not.toBeVisible();

		// Inline Set WPM accepts a number and closes on submit.
		await page.keyboard.press("/");
		await page.keyboard.type("set wpm");
		await page.keyboard.press("Enter");
		const field = dialog.getByRole("textbox");
		await expect(field).toHaveValue("250");
		await field.fill("320");
		await field.press("Enter");
		await expect(dialog).not.toBeVisible();
		await expect(page.getByTestId("wpm")).toHaveText("320 WPM");
	});
});
