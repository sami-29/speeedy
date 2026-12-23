import { expect, type Page, test } from "@playwright/test";
import { planSnapshot } from "@speeedy/contracts";
import { fakeApi } from "./fake-api.ts";
import { settled } from "./motion.ts";
import { settings } from "./settings-panel.ts";

const label = "Also by the maker of Speeedy";
const preference = "Show what else the maker of Speeedy is working on";
const plus = planSnapshot({ entitlement: { plan: "plus", status: "active" } });
const free = planSnapshot(null);

async function open(page: Page) {
	await page.goto("/library");
	await expect(page.getByTestId("library-empty")).toBeVisible();
	await expect(page.getByLabel(label)).toHaveCount(0);
	await page
		.getByRole("textbox", { name: "Text to read" })
		.fill("One two three four five six seven eight.");
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

async function finish(page: Page) {
	const plan = page.waitForResponse("**/api/plan");
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(page.getByLabel(label)).toHaveCount(0);
	const panel = page.getByRole("region", { name: "Session done" });
	await expect(panel).toBeVisible({ timeout: 15_000 });
	await (await plan).finished();
	await settled(page);
	return panel;
}

test("after the tip is dismissed, a promotion appears only at the end and stays dismissed after reload", async ({
	page,
}) => {
	await fakeApi(page, "/api/plan", [200, free]);
	await open(page);
	const panel = await finish(page);
	await expect(panel.getByText(/no third-party ads/)).toBeVisible();
	await expect(panel.getByLabel(label)).toHaveCount(0);
	await panel.getByRole("button", { name: "Dismiss" }).click();
	await page.goto("/library");
	const line = page.getByLabel(label);
	await expect(line).toBeVisible();
	await page
		.getByRole("textbox", { name: "Text to read" })
		.fill("Another short text to finish.");
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await expect(line).toHaveCount(0);
	await finish(page);
	await expect(
		panel.getByRole("link", { name: "Test project" }),
	).toHaveAttribute("href", "https://project.example/");
	await expect(panel.getByText("Tip on Ko-fi")).toHaveCount(0);
	await line.getByRole("button", { name: "Dismiss" }).click();
	await expect(line).toHaveCount(0);
	await page.goto("/stats");
	await expect(page.getByTestId("stats-totals")).toBeVisible();
	const plan = page.waitForResponse("**/api/plan");
	await page.reload();
	await (await plan).finished();
	await settled(page);
	await expect(line).toHaveCount(0);
});

test("Plus with Sync off hides the box until the reader opts into promotions", async ({
	page,
}) => {
	await fakeApi(page, "/api/plan", [200, plus]);
	await fakeApi(page, "/api/sync/consent", [
		200,
		{ sync: true, consent: "off", account: "acct-1" },
	]);
	await open(page);
	const panel = await finish(page);
	await expect(panel.locator("aside")).toHaveCount(0);
	const check = (await settings(page)).getByRole("checkbox", {
		name: preference,
	});
	await expect(check).toBeEnabled();
	await expect(check).not.toBeChecked();
	await check.check();
	await page.goto("/stats");
	await expect(page.getByLabel(label)).toBeVisible();
});

test("a free reader sees a checked setting with a plain link to Plus", async ({
	page,
}) => {
	await fakeApi(page, "/api/plan", [200, free]);
	await open(page);
	const panel = await settings(page);
	const check = panel.getByRole("checkbox", { name: preference });
	await expect(check).toBeDisabled();
	await expect(check).toBeChecked();
	await expect(panel.locator('a[href="/plus"]')).toHaveCount(1);
});

test("a failed plan check leaves the session box empty", async ({ page }) => {
	await fakeApi(page, "/api/plan", [503, free]);
	await open(page);
	await expect((await finish(page)).locator("aside")).toHaveCount(0);
});

test("the Android app leaves out promotions and their setting", async ({
	page,
}) => {
	await fakeApi(page, "/api/plan", [200, free]);
	await page.goto("/stats?ref=twa");
	await expect(page.getByTestId("stats-empty")).toBeVisible();
	await expect(page.getByLabel(label)).toHaveCount(0);
	await open(page);
	await expect((await settings(page)).getByText(preference)).toHaveCount(0);
});
