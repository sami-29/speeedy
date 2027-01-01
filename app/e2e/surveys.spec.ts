import { mkdirSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";

type Sent = { event: string; properties: Record<string, unknown> };
type Posted = { website?: string; events: Sent[] };

/** Collects what the page posts to /api/e, and every address it asks for. */
async function capture(page: Page, status = 202) {
	const posted: Posted[] = [];
	const urls: string[] = [];
	page.on("request", (request) => urls.push(request.url()));
	await page.route("**/api/e", async (route) => {
		const body = route.request().postDataJSON() as Posted;
		posted.push(body);
		const feedback = body.events.some((e) => e.event === "feedback_sent");
		await route.fulfill({ status: feedback ? status : 202 });
	});
	const named = (name: string) =>
		posted.flatMap((body) => body.events).filter((e) => e.event === name);
	return { posted, urls, named };
}

/** Puts Sessions straight into the Library's database, as if they had been read. */
async function seedSessions(page: Page, count: number) {
	await page.goto("/library");
	await expect(page.getByTestId("library-empty")).toBeVisible();
	await page.evaluate(async (count) => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("speeedy-library");
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction("sessions", "readwrite");
			for (let i = 0; i < count; i++) {
				tx.objectStore("sessions").put({
					id: `seed-${i}`,
					date: "2026-11-01",
					startedAt: Date.UTC(2026, 10, 1, 12) + i,
					activeMs: 90_000,
					wordsRead: 400,
					wpm: 260,
					documentId: null,
				});
			}
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
		db.close();
	}, count);
}

const openFeedback = async (page: Page) => {
	await page.getByRole("button", { name: "Send feedback" }).click();
	const dialog = page.getByRole("dialog", { name: "Send feedback." });
	await expect(dialog).toBeVisible();
	return dialog;
};

async function fill(page: Page, message: string) {
	const dialog = page.getByRole("dialog", { name: "Send feedback." });
	await dialog.getByRole("radio", { name: "An idea" }).check();
	await dialog.getByRole("radio", { name: "Library and stats" }).check();
	await dialog.getByLabel("Your message").fill(message);
}

async function expectNoAxeViolations(page: Page) {
	await settled(page);
	const results = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
		.analyze();
	expect(results.violations).toEqual([]);
}

test.describe("the feedback form", () => {
	test("sends the choices, the message, the version, route and surface", async ({
		page,
		context,
	}) => {
		const { posted, urls, named } = await capture(page);
		await page.goto("/library");
		const dialog = await openFeedback(page);
		await expect(dialog.locator('input[type="email"]')).toHaveCount(0);
		await expect(dialog).toContainText("Want a reply?");
		await expect(
			dialog.getByRole("link", { name: "open an issue" }),
		).toHaveAttribute("href", /github\.com\/sami-29\/speeedy\/issues/);
		await expect(
			dialog.getByRole("link", { name: "email us" }),
		).toHaveAttribute("href", /^mailto:/);
		await expectNoAxeViolations(page);

		await fill(page, "Sort the Library by title.");
		await dialog.getByRole("button", { name: "Send", exact: true }).click();
		await expect(dialog.getByRole("status")).toContainText("Thanks");

		expect(named("feedback_sent")[0]?.properties).toMatchObject({
			topic: "idea",
			area: "library",
			message: "Sort the Library by title.",
			app_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
			route: "/library",
			surface: "web",
		});
		expect(
			posted.find((body) => body.events[0]?.event === "feedback_sent")?.website,
		).toBe("");
		// The honeypot took Turnstile's place: nothing from Cloudflare's widget, no cookie.
		expect(urls.join("\n")).not.toMatch(
			/challenges\.cloudflare\.com|turnstile/,
		);
		expect(await context.cookies()).toEqual([]);
	});

	test("fits a phone: no choice is pushed off the sheet", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto("/library");
		const dialog = await openFeedback(page);
		const overflow = await dialog.evaluate(
			(sheet) => sheet.scrollWidth - sheet.clientWidth,
		);
		expect(overflow).toBe(0);
		for (const radio of await dialog.getByRole("radio").all()) {
			const box = await radio.boundingBox();
			expect(box?.x).toBeGreaterThanOrEqual(0);
			expect((box?.x ?? 390) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
		}
	});

	test("keeps the message and says why when it cannot be sent", async ({
		page,
	}) => {
		await capture(page, 429);
		await page.goto("/library");
		const dialog = await openFeedback(page);
		await fill(page, "Once more.");
		await dialog.getByRole("button", { name: "Send", exact: true }).click();
		await expect(dialog.getByRole("alert")).toContainText("a minute");
		await expect(dialog.getByLabel("Your message")).toHaveValue("Once more.");
	});

	test("opens from the reader, and typing in it does not start the reading", async ({
		page,
	}) => {
		const { named } = await capture(page);
		await page.goto("/reader");
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill("word ".repeat(300));
		await page.getByRole("button", { name: "Start" }).click();
		await page.getByRole("button", { name: "Play", exact: true }).click();
		// The row that holds "Send feedback" is hidden while the words run.
		await page.getByRole("button", { name: "Pause" }).click();
		const dialog = await openFeedback(page);
		// "k" on a button would start the reading if the page behind heard it.
		await dialog.getByRole("button", { name: "Close" }).focus();
		await page.keyboard.press("k");
		await fill(page, "k and space stay in the box");
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		await expect(page.getByRole("button", { name: "Play" })).toBeVisible();

		await openFeedback(page);
		await fill(page, "From the reader.");
		await dialog.getByRole("button", { name: "Send", exact: true }).click();
		await expect
			.poll(() => named("feedback_sent")[0]?.properties.route)
			.toBe("/reader");
	});
});

test.describe("micro-surveys", () => {
	const survey = (page: Page) => page.getByTestId("survey");

	test("asks one question after reading, and one tap answers it", async ({
		page,
	}) => {
		const { named } = await capture(page);
		await seedSessions(page, 3);
		await page.goto("/library");
		await expect(survey(page)).toHaveCount(1);
		await expect(survey(page)).toContainText("How did you find Speeedy?");
		await expectNoAxeViolations(page);
		await survey(page).getByRole("button", { name: "Reddit" }).click();
		await expect
			.poll(() => named("survey_found").map((e) => e.properties.answer), {
				timeout: 10_000,
			})
			.toEqual(["reddit"]);
		await expect(survey(page)).toContainText("Thanks");
		await page.reload();
		await expect(page.getByTestId("library-line")).toBeVisible();
		await expect(survey(page)).toHaveCount(0);
	});

	test("don't ask again turns all of them off", async ({ page }) => {
		const { named } = await capture(page);
		await seedSessions(page, 12);
		await page.goto("/library");
		await survey(page).getByRole("button", { name: "Don't ask again" }).click();
		await expect(survey(page)).toHaveCount(0);
		await page.goto("/stats");
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await page.waitForTimeout(500);
		await expect(survey(page)).toHaveCount(0);
		expect(named("survey_found")).toEqual([]);
	});

	test("comes when the reader leaves a text, never over the words", async ({
		page,
	}) => {
		await capture(page);
		await seedSessions(page, 2);
		// Two earlier Sessions: the third, read now, makes "what are you reading" due too.
		await page.evaluate(() =>
			localStorage.setItem(
				"speeedy.surveys",
				JSON.stringify({ shown: ["survey_found"], shownAtSessions: 1 }),
			),
		);
		await page.goto("/reader");
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill("word ".repeat(300));
		await page.getByRole("button", { name: "Start" }).click();
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
		await page.waitForTimeout(600);
		await page.getByRole("button", { name: "Pause" }).click();
		await expect(survey(page)).toHaveCount(0);
		await page.getByRole("button", { name: "New text", exact: true }).click();
		await expect(survey(page)).toContainText("What are you mainly reading?");
	});

	test("saves screenshots at 390px and 1440px", async ({ page }) => {
		test.skip(!process.env.SHOTS, "set SHOTS=<dir> to save screenshots");
		const dir = process.env.SHOTS as string;
		mkdirSync(dir, { recursive: true });
		await capture(page);
		await seedSessions(page, 3);
		for (const [width, height] of [
			[390, 844],
			[1440, 900],
		] as const) {
			await page.setViewportSize({ width, height });
			await page.evaluate(() => localStorage.removeItem("speeedy.surveys"));
			await page.goto("/library");
			await expect(survey(page)).toBeVisible();
			await page.screenshot({ path: `${dir}/survey-library-${width}.png` });
			await openFeedback(page);
			await page.screenshot({ path: `${dir}/feedback-${width}.png` });
			await page
				.getByRole("button", { name: "Close" })
				.scrollIntoViewIfNeeded();
			await page.screenshot({ path: `${dir}/feedback-end-${width}.png` });
			await page.keyboard.press("Escape");
			// Clear the record before leaving, so the next page's own check starts clean.
			await page.evaluate(() => localStorage.removeItem("speeedy.surveys"));
			await page.goto("/stats");
			await expect(survey(page)).toBeVisible();
			await page.screenshot({ path: `${dir}/survey-stats-${width}.png` });
			await page.evaluate(() => localStorage.removeItem("speeedy.surveys"));
			await page.goto("/reader");
			await expect(survey(page)).toBeVisible();
			await page.screenshot({
				path: `${dir}/survey-reader-start-${width}.png`,
			});
			await page
				.getByRole("textbox", { name: "Text to read" })
				.fill("one two three four five six ".repeat(60));
			await page.getByRole("button", { name: "Start", exact: true }).click();
			await expect(page.getByTestId("word")).toHaveText(/\S/);
			await page.screenshot({ path: `${dir}/reader-paused-${width}.png` });
			await page.getByRole("button", { name: "New text", exact: true }).click();
		}
	});
});
