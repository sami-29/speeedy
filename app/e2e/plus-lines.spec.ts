import { expect, type Page, test } from "@playwright/test";
import { planSnapshot } from "@speeedy/contracts";
import { fakeApi } from "./fake-api.ts";
import { settled } from "./motion.ts";
import { stubSpeech } from "./speech-stub.ts";

type Sent = { event: string; properties: Record<string, unknown> };

const free = planSnapshot(null);
const promotionLabel = "Also by the maker of Speeedy";

async function captureEvents(page: Page): Promise<Sent[]> {
	const events: Sent[] = [];
	await page.route("**/api/e", async (route) => {
		const body = route.request().postDataJSON() as { events: Sent[] };
		events.push(...body.events);
		await route.fulfill({ status: 202 });
	});
	return events;
}

async function openText(page: Page, text: string) {
	await page.goto("/library");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

async function finishListen(page: Page) {
	const modeGroup = page.getByRole("group", { name: "Reading Mode" });
	const listenBtn = modeGroup.getByRole("button", { name: "Listen" });
	if ((await listenBtn.getAttribute("aria-pressed")) !== "true") {
		await listenBtn.click();
		await expect(page.getByTestId("listen")).toBeVisible();
	}
	const plan = page.waitForResponse("**/api/plan");
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(page.locator("[data-plus-line]")).toHaveCount(0);
	const panel = page.getByRole("region", { name: "Session done" });
	await expect(panel).toBeVisible({ timeout: 15_000 });
	await (await plan).finished();
	await settled(page);
	return panel;
}

test("after a finished Listen Session, the Server Voices line replaces the tip, obeys its 7-day cooldown and counts shown/pressed", async ({
	page,
}) => {
	await stubSpeech(page, { msPerWord: 40 });
	await fakeApi(page, "/api/plan", [200, free]);
	const events = await captureEvents(page);

	await openText(page, "One two three four.");
	const panel = await finishListen(page);

	const line = panel.locator('[data-plus-line="listen-voices"]');
	await expect(line).toBeVisible();
	await expect(line).toContainText(/Server Voices/);
	// Takes the place of the tip and House Promotions so the box shows one thing.
	await expect(panel.getByText(/no third-party ads/)).toHaveCount(0);
	await expect(panel.getByLabel(promotionLabel)).toHaveCount(0);

	const plusLink = line.getByRole("link", { name: "What Plus adds" });
	const dismissBtn = line.getByRole("button", { name: "Dismiss" });
	await expect(plusLink).toHaveAttribute("href", "/plus");
	expect((await plusLink.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
		44,
	);
	expect((await dismissBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
		44,
	);

	await expect
		.poll(
			() =>
				events.filter(
					(e) =>
						e.event === "plus_line_shown" &&
						e.properties.line === "listen-voices",
				).length,
			{ timeout: 10_000 },
		)
		.toBe(1);
	expect(JSON.stringify(events)).not.toContain("One two three four");

	// Closing hides it for the rest of the week and keeps focus on the Close button.
	await dismissBtn.click();
	await expect(line).toHaveCount(0);
	await expect(panel.getByRole("button", { name: "Close" })).toBeFocused();

	await openText(page, "Five six seven eight.");
	const secondPanel = await finishListen(page);
	await expect(
		secondPanel.locator('[data-plus-line="listen-voices"]'),
	).toHaveCount(0);
	await expect(secondPanel.getByText(/no third-party ads/)).toBeVisible();

	// Day 6 edge: still hidden.
	await page.evaluate(() => {
		const key = "speeedy.plus-line.listen-voices";
		const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as {
			shownDay: number;
			closedDay: number;
		};
		localStorage.setItem(
			key,
			JSON.stringify({
				shownDay: saved.shownDay - 6,
				closedDay: saved.closedDay - 6,
			}),
		);
	});
	await openText(page, "Nine ten eleven twelve.");
	const daySixPanel = await finishListen(page);
	await expect(
		daySixPanel.locator('[data-plus-line="listen-voices"]'),
	).toHaveCount(0);

	// Day 7 edge: eligible again, and pressing the link counts plus_line_pressed.
	await page.evaluate(() => {
		const key = "speeedy.plus-line.listen-voices";
		const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as {
			shownDay: number;
			closedDay: number;
		};
		localStorage.setItem(
			key,
			JSON.stringify({
				shownDay: saved.shownDay - 1,
				closedDay: saved.closedDay - 1,
			}),
		);
	});
	await openText(page, "Alpha beta gamma delta.");
	const daySevenPanel = await finishListen(page);
	const returnedLine = daySevenPanel.locator(
		'[data-plus-line="listen-voices"]',
	);
	await expect(returnedLine).toBeVisible();
	await returnedLine.getByRole("link", { name: "What Plus adds" }).click();
	await expect(page).toHaveURL(/\/plus$/);
	await expect
		.poll(
			() =>
				events.filter(
					(e) =>
						e.event === "plus_line_pressed" &&
						e.properties.line === "listen-voices",
				).length,
			{ timeout: 10_000 },
		)
		.toBe(1);
});

test("in the Library, the Sync line appears once at least two texts have been read from, counts shown/pressed, and stays hidden after closing", async ({
	page,
}) => {
	await fakeApi(page, "/api/plan", [200, free]);
	const events = await captureEvents(page);

	// First text: read a little, then return to Library (only one text read -> no Sync line).
	await openText(
		page,
		"First book with enough words to read and pause before finishing it cleanly.",
	);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(page.getByTestId("word")).not.toHaveText("First");
	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();
	// Never shows while a text is open and unfinished in the reader.
	await expect(page.locator("[data-plus-line]")).toHaveCount(0);

	const firstPlan = page.waitForResponse("**/api/plan");
	await page.goto("/library");
	await (await firstPlan).finished();
	await settled(page);
	await expect(page.locator('[data-plus-line="library-sync"]')).toHaveCount(0);

	// Second text: read a little, pause, and return to Library.
	await openText(
		page,
		"Second book with enough words to read and pause before finishing it cleanly.",
	);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(page.getByTestId("word")).not.toHaveText("Second");
	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();
	await expect(page.locator("[data-plus-line]")).toHaveCount(0);

	const secondPlan = page.waitForResponse("**/api/plan");
	await page.goto("/library");
	await (await secondPlan).finished();
	await settled(page);

	const line = page.locator('[data-plus-line="library-sync"]');
	await expect(line).toBeVisible();
	await expect(line).toContainText(/Sync/);
	await expect(page.getByLabel(promotionLabel)).toHaveCount(0);

	const plusLink = line.getByRole("link", { name: "What Plus adds" });
	const dismissBtn = line.getByRole("button", { name: "Dismiss" });
	await expect(plusLink).toHaveAttribute("href", "/plus");
	expect((await plusLink.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
		44,
	);
	expect((await dismissBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
		44,
	);

	await expect
		.poll(
			() =>
				events.filter(
					(e) =>
						e.event === "plus_line_shown" &&
						e.properties.line === "library-sync",
				).length,
			{ timeout: 10_000 },
		)
		.toBe(1);
	expect(JSON.stringify(events)).not.toContain("First book");
	expect(JSON.stringify(events)).not.toContain("Second book");

	// Pressing the link counts plus_line_pressed and goes to /plus.
	await line.getByRole("link", { name: "What Plus adds" }).click();
	await expect(page).toHaveURL(/\/plus$/);
	await expect
		.poll(
			() =>
				events.filter(
					(e) =>
						e.event === "plus_line_pressed" &&
						e.properties.line === "library-sync",
				).length,
			{ timeout: 10_000 },
		)
		.toBe(1);

	// Returning on the same day before closing still shows it; closing hides it for the rest of the week.
	const thirdPlan = page.waitForResponse("**/api/plan");
	await page.goto("/library");
	await (await thirdPlan).finished();
	await settled(page);
	await expect(line).toBeVisible();
	await line.getByRole("button", { name: "Dismiss" }).click();
	await expect(line).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Download backup" }),
	).toBeFocused();

	const reloadPlan = page.waitForResponse("**/api/plan");
	await page.reload();
	await (await reloadPlan).finished();
	await settled(page);
	await expect(line).toHaveCount(0);
	await expect(page.getByLabel(promotionLabel)).toBeVisible();
});
