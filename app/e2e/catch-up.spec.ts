import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { fakeApi } from "./fake-api.ts";
import { settled } from "./motion.ts";
import {
	AI_ACCURACY,
	type Body,
	button,
	FRENCH,
	open,
	PERMITTED,
	paragraph,
	placeWord,
	reminderProvenance,
	standIn,
	storedQuizzes,
	TAGS,
	TRAVEL,
	usageOf,
} from "./quiz-world.ts";
import { settings } from "./settings-panel.ts";
import { saveTheme } from "./theme.ts";

const link = (page: Page) => page.getByTestId("catch-up-open");
const panel = (page: Page) => page.getByTestId("catch-up-panel");
const text = (page: Page) => page.getByTestId("reminder-text");
const reminder =
	"The traveller followed the old road. Along the way, he saw how wide the river was.";
const day = 86400000;

async function returning(
	page: Page,
	days = 2,
	source = TRAVEL,
	{
		flags = true,
		permitted = false,
	}: { flags?: boolean; permitted?: boolean } = {},
) {
	const { world, seen } = await standIn(page, permitted ? PERMITTED : {}, {
		flags,
	});
	const posts: Body[] = [];
	let aborted = 0;
	page.on("requestfailed", (req) => {
		if (req.url().endsWith("/api/ai/reminder")) aborted++;
	});
	const response = {
		error: false,
		hold: undefined as Promise<void> | undefined,
	};
	await page.route("**/api/ai/reminder", async (route) => {
		posts.push(route.request().postDataJSON() as Body);
		await response.hold;
		if (response.error)
			return route.fulfill({ status: 502, json: { error: "ai_failed" } });
		await route.fulfill({
			json: {
				reminder,
				provenance: reminderProvenance(),
				usage: usageOf(15, "on", 300, { adult: true, permission: true }),
			},
		});
	});
	await open(page, source);
	// A saved place immediately before the unique p8s0 marker.
	await page.evaluate(
		() =>
			new Promise<void>((resolve, reject) => {
				const request = indexedDB.open("speeedy-library");
				request.onsuccess = () => {
					const db = request.result;
					const tx = db.transaction("documents", "readwrite");
					const store = tx.objectStore("documents");
					const rows = store.getAll();
					rows.onsuccess = () =>
						store.put({
							...rows.result[0],
							position: { block: 8, offset: 14 },
							progress: 0.27,
							lastReadAt: Date.now(),
							positionChangedAt: Date.now(),
						});
					tx.oncomplete = () => {
						db.close();
						resolve();
					};
					tx.onabort = () => reject(tx.error);
				};
				request.onerror = () => reject(request.error);
			}),
	);
	await page.clock.fastForward(days * day);
	await page.reload();
	await expect(button(page, "Play")).toBeVisible();
	return { world, seen, posts, response, aborted: () => aborted };
}

test("does not offer a reminder after one day", async ({ page }) => {
	await returning(page, 1);
	await expect(link(page)).toHaveCount(0);
	await page.clock.fastForward(day);
	await page.reload();
	await expect(link(page)).toBeVisible();
});

test("a Sync move after opening keeps the offer but sends only up to the new place", async ({
	page,
}) => {
	const { posts } = await returning(page, 2, TRAVEL, { permitted: true });
	const record = await page.evaluate(
		() =>
			new Promise<{ id: string; contentHash: string; title: string }>(
				(resolve, reject) => {
					const open = indexedDB.open("speeedy-library");
					open.onsuccess = () => {
						const db = open.result;
						const rows = db
							.transaction("documents")
							.objectStore("documents")
							.getAll();
						rows.onsuccess = () => {
							db.close();
							resolve(rows.result[0]);
						};
						rows.onerror = () => reject(rows.error);
					};
					open.onerror = () => reject(open.error);
				},
			),
	);
	await fakeApi(page, "/api/sync/consent", [
		200,
		{ sync: true, consent: "on", account: "acct-1" },
	]);
	await fakeApi(page, "/api/sync/push", [
		200,
		{ cursor: "gen-1.2", refused: [] },
	]);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const positionChangedAt = await page.evaluate(() => Date.now() - 1000);
	await page.route("**/api/sync/pull", async (route) => {
		await held;
		await route.fulfill({
			json: {
				generation: "gen-1",
				documents: [
					{
						id: record.id,
						contentHash: record.contentHash,
						title: record.title,
						language: "en",
						titleChangedAt: 0,
						languageOverride: null,
						languageOverrideChangedAt: 0,
						position: { block: 6, offset: 0 },
						progress: 0.2,
						positionChangedAt,
					},
				],
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
				cursor: "gen-1.1",
				reset: false,
				hasMore: false,
				usedBytes: 0,
				account: "acct-1",
			},
		});
	});
	await page.reload();
	await expect(link(page)).toBeVisible();
	release();
	await expect(page.getByTestId("sync-moved")).toBeVisible();
	await link(page).click();
	await button(page, "Make a reminder").click();
	await expect(text(page)).toBeVisible();
	expect(posts[0]?.passage).toBe(
		Array.from({ length: 6 }, (_, i) => paragraph(i)).join("\n\n"),
	);
	// On the next opening the recent read on the other device counts.
	await page.reload();
	await expect(button(page, "Play")).toBeVisible();
	await expect(link(page)).toHaveCount(0);
});

test("with no flag config there is no Catch me up, and no AI setting", async ({
	page,
}) => {
	const { posts } = await returning(page, 3, TRAVEL, { flags: false });
	await expect(link(page)).toHaveCount(0);
	const drawer = await settings(page);
	await expect(
		drawer.getByRole("checkbox", { name: "Hide AI features", exact: true }),
	).toHaveCount(0);
	await expect(drawer).not.toContainText("Catch me up");
	expect(posts).toHaveLength(0);
});

test("a move forward on this device keeps the reminder at the saved place", async ({
	page,
}) => {
	const { posts } = await returning(page, 2, TRAVEL, { permitted: true });
	const before = await placeWord(page);
	for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
	await expect.poll(() => placeWord(page)).toBeGreaterThan(before);
	await expect(link(page)).toBeVisible();
	await link(page).click();
	await button(page, "Make a reminder").click();
	await expect(text(page)).toHaveText(reminder);
	expect(posts[0]?.passage).toBe(
		[
			...Array.from({ length: 8 }, (_, i) => paragraph(i)),
			"The traveller",
		].join("\n\n"),
	);
});

test("a Sync move back as the document opens is followed, whenever it lands", async ({
	page,
}) => {
	// Three days away, and the other device read two days ago: still away long enough, so
	// the place Sync brings is used whether it lands before the reader shows or after.
	const { posts } = await returning(page, 3, TRAVEL, { permitted: true });
	const record = await page.evaluate(
		() =>
			new Promise<{ id: string; contentHash: string; title: string }>(
				(resolve, reject) => {
					const open = indexedDB.open("speeedy-library");
					open.onsuccess = () => {
						const db = open.result;
						const rows = db
							.transaction("documents")
							.objectStore("documents")
							.getAll();
						rows.onsuccess = () => {
							db.close();
							resolve(rows.result[0]);
						};
						rows.onerror = () => reject(rows.error);
					};
					open.onerror = () => reject(open.error);
				},
			),
	);
	await fakeApi(page, "/api/sync/consent", [
		200,
		{ sync: true, consent: "on", account: "acct-1" },
	]);
	await fakeApi(page, "/api/sync/push", [
		200,
		{ cursor: "gen-1.2", refused: [] },
	]);
	const positionChangedAt = await page.evaluate(
		() => Date.now() - 2 * 86400000,
	);
	await page.route("**/api/sync/pull", (route) =>
		route.fulfill({
			json: {
				generation: "gen-1",
				documents: [
					{
						id: record.id,
						contentHash: record.contentHash,
						title: record.title,
						language: "en",
						titleChangedAt: 0,
						languageOverride: null,
						languageOverrideChangedAt: 0,
						position: { block: 6, offset: 0 },
						progress: 0.2,
						positionChangedAt,
					},
				],
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
				cursor: "gen-1.1",
				reset: false,
				hasMore: false,
				usedBytes: 0,
				account: "acct-1",
			},
		}),
	);
	await page.reload();
	await expect(link(page)).toBeVisible();
	await expect(page.getByTestId("sync-moved")).toBeVisible();
	await link(page).click();
	await button(page, "Make a reminder").click();
	await expect(text(page)).toBeVisible();
	expect(posts[0]?.passage).toBe(
		Array.from({ length: 6 }, (_, i) => paragraph(i)).join("\n\n"),
	);
});

test("does not offer a reminder for a French document", async ({ page }) => {
	await returning(page, 2, FRENCH);
	await expect(link(page)).toHaveCount(0);
});

test("after 48 hours, asks once by keyboard, stops exactly at the saved place and reopens offline for free", async ({
	page,
}) => {
	const { world, seen, posts } = await returning(page);
	await expect(button(page, "Play")).toBeFocused();
	await expect(link(page)).toHaveAccessibleName("Catch me up Beta");
	await link(page).focus();
	await page.keyboard.press("Enter");
	const notice = panel(page).getByRole("region", {
		name: "Before anything is sent",
	});
	await expect(notice).toContainText("6,000 words before your place");
	await expect(notice).toContainText("through OpenRouter");
	await expect(panel(page)).toHaveAccessibleName("Catch me up Beta");
	await expect(panel(page).getByRole("heading", { level: 2 })).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(button(page, "Close")).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(
		panel(page).getByRole("link", { name: "How Quiz me handles your text" }),
	).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(button(page, "Send it and make a reminder")).toBeFocused();
	await page.keyboard.press("Tab");
	await page.keyboard.press("Enter");
	await expect(button(page, "Make a reminder")).toBeFocused();
	expect(posts).toHaveLength(0);
	await page.keyboard.press("Enter");
	await expect(notice.getByRole("heading")).toBeFocused();
	await page.keyboard.press("Tab");
	await page.keyboard.press("Tab");
	await page.keyboard.press("Enter");
	await expect(text(page)).toHaveText(reminder);
	await expect(
		panel(page).getByRole("heading", { name: "The part before your place" }),
	).toBeFocused();
	expect(posts).toEqual([
		{
			language: "en",
			passage: [
				...Array.from({ length: 8 }, (_, i) => paragraph(i)),
				"The traveller",
			].join("\n\n"),
		},
	]);
	expect(JSON.stringify(posts)).not.toMatch(/p8s0|p9s0/);
	await expect(page.getByTestId("reminder-usage")).toContainText("285 of 300");
	await expect
		.poll(() => storedQuizzes(page))
		.toMatchObject([{ kind: "reminder", data: reminder }]);
	await page.keyboard.press("Escape");
	await expect(link(page)).toBeFocused();
	world.plan = "down";
	world.usage = "down";
	await page.evaluate(() => localStorage.removeItem("speeedy.ai.consent"));
	const checks = [seen.plan, seen.usage];
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("reminder-saved")).toBeVisible();
	await expect(text(page)).toHaveText(reminder);
	expect([seen.plan, seen.usage]).toEqual(checks);
	expect(posts).toHaveLength(1);
	await button(page, "Play").click();
	await expect(button(page, "Pause")).toBeVisible();
	await expect(panel(page)).toHaveCount(0);
	await expect(link(page)).toHaveCount(0);
});

test("reader keys do not act behind Catch me up, and rewinding after closing uses the earlier place", async ({
	page,
}) => {
	const { posts } = await returning(page, 2, TRAVEL, { permitted: true });
	await link(page).click();
	await button(page, "Make a reminder").click();
	await expect(text(page)).toBeVisible();
	// Reader shortcuts stay inactive behind Catch me up, as for Check yourself.
	await page.keyboard.press("Space");
	await page.keyboard.press("f");
	await page.keyboard.press("Shift+ArrowLeft");
	await page.keyboard.press("ArrowLeft");
	await expect(panel(page)).toBeVisible();
	await expect(text(page)).toBeVisible();
	// Escape closes settings first if opened over the panel, then closes Catch me up.
	const menu = await settings(page);
	await page.keyboard.press("Escape");
	await expect(menu).toBeHidden();
	await expect(panel(page)).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(panel(page)).toHaveCount(0);
	// Once closed, rewinding moves back and a new request uses the earlier place.
	await page.keyboard.press("Shift+ArrowLeft");
	await link(page).click();
	await expect(text(page)).toHaveCount(0);
	await button(page, "Make a reminder").click();
	await expect(text(page)).toHaveText(reminder);
	expect(posts).toHaveLength(2);
	expect(posts[1]?.passage.length).toBeLessThan(posts[0]?.passage.length ?? 0);
	expect(posts[1]?.passage).not.toContain("p8s0");
	await button(page, "Close").click();
	await (await settings(page))
		.getByRole("checkbox", { name: "Hide AI features", exact: true })
		.check();
	await page.keyboard.press("Escape");
	await expect(link(page)).toHaveCount(0);
});

test("Cancel and Play abort pending requests and discard late answers", async ({
	page,
}) => {
	const { response, posts, aborted } = await returning(page, 2, TRAVEL, {
		permitted: true,
	});
	let release = () => {};
	response.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	await link(page).click();
	await button(page, "Make a reminder").click();
	await expect.poll(() => posts.length).toBe(1);
	await button(page, "Cancel").click();
	await expect.poll(aborted).toBe(1);
	await expect(page.getByTestId("reminder-usage")).toContainText("286 of 300");
	await button(page, "Make a reminder").click();
	await expect.poll(() => posts.length).toBe(2);
	await button(page, "Play").click();
	await expect.poll(aborted).toBe(2);
	release();
	await expect(button(page, "Pause")).toBeVisible();
	await expect(panel(page)).toHaveCount(0);
	await expect(text(page)).toHaveCount(0);
});

test("shares the monthly limit and never sends when it is reached", async ({
	page,
}) => {
	const { world, posts } = await returning(page);
	world.usage = usageOf(300);
	await link(page).click();
	await expect(panel(page)).toContainText("That's all 300 for this month");
	// The quiz's other ways to check yourself mean nothing here.
	await expect(panel(page)).not.toContainText("Fill in blanks");
	expect(posts).toHaveLength(0);
});

for (const family of ["speeedy", "cozy", "editorial", "custom"] as const) {
	for (const appearance of ["light", "dark"] as const) {
		for (const width of family === "speeedy" ? [320, 390, 1280] : [320]) {
			test(`Catch me up in ${family} ${appearance} at ${width}px`, async ({
				page,
			}) => {
				await page.setViewportSize({
					width,
					height: width === 320 ? 640 : width === 390 ? 844 : 800,
				});
				await page.emulateMedia({ reducedMotion: "reduce" });
				await saveTheme(
					page,
					family === "custom" ? "cozy" : family,
					appearance,
				);
				if (family === "custom")
					await page.addInitScript(() => {
						const theme = {
							id: "held-1",
							name: "Custom",
							family: "cozy",
							picks: {
								light: { paper: "#fffbee" },
								dark: { paper: "#111111" },
							},
						};
						localStorage.setItem(
							"speeedy.customThemes",
							JSON.stringify({ activeId: theme.id, saved: [theme] }),
						);
					});
				const { world, response } = await returning(page);
				const check = async (name: string) => {
					await settled(page);
					const target = name === "link" ? link(page) : panel(page);
					await expect(target).toBeVisible();
					if (name !== "link")
						await expect(
							target.getByText(AI_ACCURACY, { exact: true }),
						).toBeVisible();
					expect(
						await target.evaluate((el) => el.scrollWidth - el.clientWidth),
						name,
					).toBe(0);
					expect(
						await target.evaluate(
							(el) =>
								el
									.getAnimations({ subtree: true })
									.filter(
										(animation) =>
											Number(animation.effect?.getComputedTiming().duration) >
											1,
									).length,
						),
						name,
					).toBe(0);
					const boxes = await target
						.locator("button, a")
						.evaluateAll((elements) =>
							elements.map((el) => el.getBoundingClientRect().toJSON()),
						);
					for (const box of boxes) {
						expect(box.height, name).toBeGreaterThanOrEqual(43.5);
						expect(box.left, name).toBeGreaterThanOrEqual(0);
						expect(box.right, name).toBeLessThanOrEqual(width);
					}
					if (process.env.CATCH_UP_SHOTS && family === "speeedy")
						await page.screenshot({
							path: `${process.env.CATCH_UP_SHOTS}/${width}-${appearance}-${name}.png`,
						});
					expect(
						(await new AxeBuilder({ page }).withTags(TAGS).analyze())
							.violations,
						name,
					).toEqual([]);
				};
				await check("link");
				world.plan = "free";
				await link(page).click();
				await expect(
					page.getByTestId("reminder-free").getByRole("link"),
				).toHaveCount(1);
				await check("free");
				await button(page, "Close").click();
				world.plan = "down";
				await link(page).click();
				await expect(panel(page)).toContainText("You're offline");
				await check("offline");
				world.plan = "plus";
				await button(page, "Try again").click();
				await expect(page.getByTestId("reminder-notice")).toBeVisible();
				await check("notice");
				let release = () => {};
				response.hold = new Promise<void>((resolve) => {
					release = resolve;
				});
				response.error = true;
				await button(page, "Send it and make a reminder").click();
				await expect(page.getByTestId("reminder-making")).toBeVisible();
				await check("making");
				release();
				await expect(panel(page)).toContainText("Nothing was counted");
				await check("error");
				response.error = false;
				await button(page, "Try again").click();
				await expect(text(page)).toBeVisible();
				await check("reminder");
				await button(page, "Close").click();
				await link(page).click();
				await expect(page.getByTestId("reminder-saved")).toBeVisible();
				await check("saved");
			});
		}
	}
}
