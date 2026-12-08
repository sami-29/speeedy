import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { fakeApi } from "./fake-api.ts";
import { openHydrated } from "./hydrated.ts";

// Issue 104: the link in the notice an Account's old address gets when the Account moves.
// It opens this page with its token in the fragment; the Worker does not run under
// `vite preview`, so each test answers `/api/auth/email-revert` itself.

const TOKEN = "a".repeat(43);
const undoButton = (page: Page) =>
	page.getByRole("button", { name: "Put my Account back on this address" });

test.describe("undoing an email change (issue 104)", () => {
	test("sends the link's token only when the reader asks, then says what happened", async ({
		page,
	}) => {
		const bodies = await fakeApi(page, "/api/auth/email-revert", [
			200,
			{ ok: true },
		]);
		await openHydrated(page, `/account/email-revert#${TOKEN}`);
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"Undo the email change.",
		);
		// A mail scanner that opens the link changes nothing.
		expect(bodies).toEqual([]);
		// The token leaves the address bar and the history entry.
		expect(new URL(page.url()).hash).toBe("");
		await undoButton(page).click();
		await expect(page.getByRole("main").getByRole("status")).toContainText(
			"Your Account is back on this address",
		);
		expect(bodies).toEqual([{ token: TOKEN }]);
		await expect(
			page.getByRole("link", { name: "Sign in again" }),
		).toHaveAttribute("href", "/account/sign-in");
		await expect(undoButton(page)).toHaveCount(0);
	});

	test("says plainly when the link is used, expired or the address is taken", async ({
		page,
	}) => {
		await fakeApi(
			page,
			"/api/auth/email-revert",
			[400, { error: "invalid_link" }],
			[409, { error: "email_taken" }],
		);
		await openHydrated(page, `/account/email-revert#${TOKEN}`);
		await undoButton(page).click();
		await expect(page.getByRole("alert")).toHaveText(
			"This link has been used, is more than 7 days old, or belongs to a change that didn't go through. If you got more than one of these emails, try the link in another. Write to privacy@speeedy.app if your Account is still on the wrong address.",
		);
		await undoButton(page).click();
		await expect(page.getByRole("alert")).toHaveText(
			"Another Account now uses this address, so nothing changed. Write to privacy@speeedy.app and we'll sort it out.",
		);
	});

	test("asks for the link from the email when the page has no token", async ({
		page,
	}) => {
		await openHydrated(page, "/account/email-revert");
		await expect(page.getByRole("alert")).toHaveText(
			"This page needs the link from the email. Open it from there again.",
		);
		await expect(undoButton(page)).toHaveCount(0);
	});

	test("passes axe", async ({ page }) => {
		await openHydrated(page, `/account/email-revert#${TOKEN}`);
		await expect(undoButton(page)).toBeVisible();
		const results = await new AxeBuilder({ page }).analyze();
		expect(results.violations).toEqual([]);
	});
});
