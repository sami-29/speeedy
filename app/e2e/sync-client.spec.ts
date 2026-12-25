import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { type Document, hashDocument } from "@speeedy/contracts";
import { fakeApi } from "./fake-api.ts";
import { openHydrated } from "./hydrated.ts";

// Ticket 55: a document from the account is listed before its text arrives and is fetched
// when opened; keeping a synced document on this device only asks first; the account page
// shows the room used. The Worker does not run under `vite preview`, so each test answers
// `/api/*` itself.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const DOCUMENT: Document = {
	version: 1,
	blocks: [
		{
			kind: "paragraph",
			text: "Alpha starts the only paragraph of this text.",
			spans: [],
		},
	],
};

const TITLE = "From the account";

async function record() {
	return {
		id: "doc-account",
		contentHash: await hashDocument(DOCUMENT),
		language: "en",
		title: TITLE,
		titleChangedAt: 0,
		languageOverride: null,
		languageOverrideChangedAt: 0,
		position: { block: 0, offset: 0 },
		progress: 0,
		positionChangedAt: 0,
	};
}

/** Sync on for acct-1, whose account holds one document; its text answers `text`. */
async function accountWithOneDocument(
	page: Page,
	text: { status: number; body: string },
) {
	await fakeApi(page, "/api/sync/consent", [
		200,
		{ sync: true, consent: "on", account: "acct-1" },
	]);
	await fakeApi(page, "/api/sync/pull", [
		200,
		{
			generation: "gen-1",
			documents: [await record()],
			tombstones: [],
			sessions: [],
			settings: {},
			dailyGoalChanges: [],
			trainingResults: [],
			cursor: "gen-1.1",
			reset: false,
			hasMore: false,
			usedBytes: 300_000_000,
			account: "acct-1",
		},
	]);
	const pushes = await fakeApi(page, "/api/sync/push", [
		200,
		{ cursor: "gen-1.2", refused: [] },
	]);
	await page.route("**/api/sync/documents/**", (route) =>
		route.fulfill({
			status: text.status,
			contentType: "application/json",
			body: text.body,
		}),
	);
	return pushes as { tombstones?: { id: string }[] }[];
}

const card = (page: Page) =>
	page.getByTestId("recent-card").filter({ hasText: TITLE });

test("a document not downloaded yet is fetched when opened, or says it will come", async ({
	page,
}) => {
	await accountWithOneDocument(page, { status: 503, body: "{}" });
	await openHydrated(page, "/library");
	await expect(card(page)).toContainText("Not downloaded yet");

	await card(page).getByRole("button").first().click();
	await expect(page.getByTestId("reader-not-downloaded")).toContainText(
		"This document hasn't downloaded yet. It will when you're online.",
	);
	const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	expect(results.violations).toEqual([]);

	// Online again: opening it fetches the text first, then reads it.
	await page.unroute("**/api/sync/documents/**");
	await page.route("**/api/sync/documents/**", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(DOCUMENT),
		}),
	);
	await page.getByRole("link", { name: "Library" }).last().click();
	await card(page).getByRole("button").first().click();
	await expect(page.getByTestId("word")).toHaveText("Alpha");
});

test("keeping a synced document on this device only asks first, and Cancel keeps it synced", async ({
	page,
}) => {
	const pushes = await accountWithOneDocument(page, {
		status: 200,
		body: JSON.stringify(DOCUMENT),
	});
	await openHydrated(page, "/library");
	await expect(card(page)).not.toContainText("Not downloaded yet");

	await page.getByRole("button", { name: `Edit ${TITLE}` }).click();
	const keepHere = page.getByRole("checkbox", {
		name: "Keep on this device only",
	});
	await keepHere.check();
	await page.getByRole("button", { name: "Save" }).click();
	const dialog = page.getByTestId("device-only-confirm");
	await expect(dialog).toContainText(
		"This removes it from your account and your other devices. It stays on this device.",
	);
	await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
	const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	expect(results.violations).toEqual([]);

	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeHidden();
	await expect(keepHere).not.toBeChecked();

	await keepHere.check();
	await page.getByRole("button", { name: "Save" }).click();
	await dialog
		.getByRole("button", { name: "Keep on this device only" })
		.click();
	// It goes from the account as a delete there; this device keeps it.
	await expect
		.poll(() =>
			pushes.some((push) =>
				push?.tombstones?.some((each) => each.id === "doc-account"),
			),
		)
		.toBe(true);
	await expect(card(page)).toHaveCount(1);
});

test("the account page says how much of the synced Library is used", async ({
	page,
}) => {
	await accountWithOneDocument(page, {
		status: 200,
		body: JSON.stringify(DOCUMENT),
	});
	await fakeApi(page, "/api/auth/sign-ins", [
		200,
		{
			email: "reader@example.com",
			signIns: [
				{ id: "here", surface: "web", lastUsedAt: Date.now(), current: true },
			],
		},
	]);
	await openHydrated(page, "/account");
	await expect(page.getByTestId("account-sync-storage")).toHaveText(
		"0.3 of 1 GB used",
	);
});

test("Custom Themes follow the account: a theme from another device appears, one saved here goes up, and one deleted elsewhere gives way to its starting Theme", async ({
	page,
}) => {
	const theme = (name: string, paper: string) => ({
		name,
		family: "cozy",
		picks: { light: { paper }, dark: {} },
	});
	// This device uses Linen, saved before Sync knew of it, and has Moss; another device
	// deleted Linen and made Sky.
	await page.addInitScript(
		(saved) => {
			if (localStorage.getItem("speeedy.customThemes")) return;
			localStorage.setItem("speeedy.theme", "cozy");
			localStorage.setItem("speeedy.appearance", "light");
			localStorage.setItem(
				"speeedy.customThemes",
				JSON.stringify({ saved, activeId: "linen" }),
			);
		},
		[
			{ id: "linen", ...theme("Linen", "#fffbee") },
			{ id: "moss", ...theme("Moss", "#e8f0e0") },
		],
	);
	await fakeApi(page, "/api/sync/consent", [
		200,
		{ sync: true, consent: "on", account: "acct-1" },
	]);
	await fakeApi(page, "/api/sync/pull", [
		200,
		{
			generation: "gen-1",
			documents: [],
			tombstones: [],
			sessions: [],
			settings: {
				"customTheme:linen": { value: { deleted: true }, changedAt: 5 },
				"customTheme:sky": {
					value: theme("<b>Sky</b>", "#e0f0ff"),
					changedAt: 6,
				},
			},
			dailyGoalChanges: [],
			trainingResults: [],
			cursor: "gen-1.1",
			reset: false,
			hasMore: false,
			usedBytes: 0,
			account: "acct-1",
		},
	]);
	const pushes = (await fakeApi(page, "/api/sync/push", [
		200,
		{ cursor: "gen-1.2", refused: [] },
	])) as { settings?: Record<string, { value: unknown }> }[];

	await openHydrated(page, "/library");
	const bar = page.locator('meta[name="theme-color"]');
	// Linen was in use: Cozy, the Theme it started from, takes its place.
	await expect(bar).toHaveAttribute("content", "#dce6de");
	await expect
		.poll(() =>
			pushes.some((each) => each.settings?.["customTheme:moss"] !== undefined),
		)
		.toBe(true);
	expect(
		pushes.some((each) =>
			Object.keys(each.settings ?? {}).some(
				(key) => key.startsWith("speeedy.") || key === "appearance",
			),
		),
	).toBe(false);

	await page.getByRole("button", { name: "Theme", exact: true }).click();
	const menu = page.locator("#theme-picker");
	await expect(menu.getByRole("radio", { name: "Linen" })).toHaveCount(0);
	await expect(menu.getByRole("radio", { name: "Moss" })).toBeVisible();
	// A name is text, never markup.
	await expect(menu.getByRole("radio", { name: "<b>Sky</b>" })).toBeVisible();
	await expect(menu.locator("b")).toHaveCount(0);
	await expect(menu.getByRole("radio", { name: "Cozy" })).toBeChecked();
});
