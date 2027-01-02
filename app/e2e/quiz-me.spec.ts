import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { AI_NOTICE_VERSION, AI_PROVENANCE_SCHEMA } from "@speeedy/contracts";
import { openHydrated } from "./hydrated.ts";
import { settled } from "./motion.ts";
import {
	AI_ACCURACY,
	again,
	answerAll,
	button,
	check,
	choice,
	dailyUsageOf,
	FRENCH,
	holdQuiz,
	inPanel,
	legacyConsent,
	open,
	openQuiz,
	PERMITTED,
	panel,
	placeWord,
	quizFrom,
	readFor,
	sentencesOfPicks,
	standIn,
	TAGS,
	usageOf,
	visibleMotion,
	type World,
	wordOf,
} from "./quiz-world.ts";

import { settings } from "./settings-panel.ts";
import { type Family, saveTheme } from "./theme.ts";

test("with no flag config there is no Quiz me, no AI setting, and nothing is asked", async ({
	page,
}) => {
	const { seen } = await standIn(page, {}, { flags: false });
	await open(page);
	await readFor(page, "03:10");
	await check(page).click();
	await expect(choice(page, "Type it")).toBeVisible();
	await expect(choice(page, "Just think")).toBeVisible();
	await expect(choice(page, "Quiz me")).toHaveCount(0);
	await expect(panel(page)).not.toContainText("Plus");
	await inPanel(page, "Close").click();
	const drawer = await settings(page);
	await expect(
		drawer.getByRole("checkbox", { name: "Offer Check yourself", exact: true }),
	).toBeVisible();
	await expect(
		drawer.getByRole("checkbox", { name: "Hide AI features", exact: true }),
	).toHaveCount(0);
	await expect(drawer).not.toContainText("Quiz me");
	// The plan is read for Sync as well; the AI service is never asked.
	expect([seen.usage, seen.quiz.length]).toEqual([0, 0]);
});

test.describe("Quiz me", () => {
	test("asks first, makes the quiz from the passage, shows each proof, and the jump can be undone", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page);
		await open(page);
		await readFor(page, "03:10");
		const stopped = await placeWord(page);
		await check(page).click();
		await expect(choice(page, "Quiz me")).toHaveAttribute(
			"aria-pressed",
			"false",
		);
		await choice(page, "Quiz me").click();

		// The heading and one accuracy line come before sending, and nothing has been sent.
		await expect(
			panel(page).getByRole("heading", { name: "AI quiz", exact: true }),
		).toBeVisible();
		await expect(
			panel(page).getByText(AI_ACCURACY, { exact: true }),
		).toHaveCount(1);
		const notice = page.getByTestId("quiz-notice");
		await expect(notice).toBeVisible();
		await expect(notice).toContainText(
			"through OpenRouter to Doubleword to make an AI quiz",
		);
		await expect(notice).toContainText(
			"Only send text you're allowed to share. Leave out private or sensitive information.",
		);
		await expect(
			notice.getByRole("link", { name: "How Quiz me handles your text" }),
		).toHaveAttribute("href", /\/privacy#ai$/);
		await expect(notice).not.toContainText(/in the EU/i);
		await expect(notice).not.toContainText(/isn't stored/i);
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"286 of 300 left this month. Resets on 1 Jan.",
		);
		// Choosing Quiz me never moves the keyboard.
		await expect(choice(page, "Quiz me")).toBeFocused();
		expect(seen.quiz).toHaveLength(0);
		expect(seen.permissions).toEqual([]);

		const release = holdQuiz(world);
		await inPanel(page, "Send it and make the quiz").click();
		await expect(page.getByTestId("quiz-making")).toHaveText(
			"Making your quiz. It can take a little while.",
		);
		await expect(inPanel(page, "Cancel")).toBeFocused();
		await expect.poll(() => seen.quiz.length).toBe(1);
		expect(seen.permissions).toEqual([
			{
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId: "acc-a",
				revision: 0,
			},
		]);
		release();

		await expect(
			panel(page).getByRole("heading", { name: "AI quiz", exact: true }),
		).toBeFocused();
		await expect(
			panel(page).getByText(AI_ACCURACY, { exact: true }),
		).toHaveCount(1);
		// Machine-readable provenance is attached to the rendered quiz.
		await expect(page.getByTestId("quiz-me")).toHaveAttribute(
			"data-ai-generated",
			"true",
		);
		const quizProv = JSON.parse(
			(await page.locator("script[data-ai-provenance]").textContent()) ?? "{}",
		);
		expect(quizProv).toMatchObject({
			schema: AI_PROVENANCE_SCHEMA,
			aiGenerated: true,
			kind: "quiz",
			generator: "speeedy",
		});
		// One request: the passage and its language, nothing else.
		expect(Object.keys(seen.quiz[0] ?? {}).sort()).toEqual([
			"language",
			"passage",
		]);
		expect(seen.quiz[0]?.language).toBe("en");
		await expect(page.getByTestId("quiz-progress")).toHaveText(
			"0 of 5 answered",
		);
		await expect(inPanel(page, "See my result")).toBeDisabled();
		await answerAll(page);

		await expect(
			panel(page).getByRole("heading", { name: "AI quiz answers" }),
		).toBeFocused();
		await expect(
			panel(page).getByText(AI_ACCURACY, { exact: true }),
		).toHaveCount(1);
		await expect(page.getByTestId("quiz-score")).toHaveText("3 of 5 right");
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"285 of 300 left this month. Resets on 1 Jan.",
		);
		const results = page.getByTestId("quiz-result");
		await expect(results).toHaveCount(5);
		// "Don't offer this again" belongs to the first step only.
		await expect(
			panel(page).getByRole("button", { name: "Don't offer this again" }),
		).toHaveCount(0);
		const proofs = await page.getByTestId("quiz-proof").allTextContents();
		expect(proofs).toEqual(sentencesOfPicks(seen.quiz[0]?.passage ?? ""));
		await expect(results.nth(0)).toContainText("The sentence the AI used");
		await expect(results.nth(0)).not.toContainText(/proves it/i);
		await expect(page.getByTestId("quiz-proof").first()).toHaveAttribute(
			"data-ai-source",
			"quote",
		);
		await expect(results.nth(0)).toContainText("Right.");
		await expect(results.nth(3)).toContainText("Not quite.");
		await expect(results.nth(3)).toContainText("You chose: Over the hill");
		await expect(results.nth(3)).toContainText(
			"The answer: Along the old road",
		);

		// The proving sentence is found in the document, and the jump can be undone.
		await results
			.nth(1)
			.getByRole("button", { name: "Go to this sentence in the text" })
			.click();
		await expect(panel(page)).toHaveCount(0);
		await expect(button(page, "Undo jump")).toBeVisible();
		expect(Math.abs((await placeWord(page)) - wordOf(proofs[1] ?? ""))).toBe(0);
		await button(page, "Undo jump").click();
		expect(Math.abs((await placeWord(page)) - stopped)).toBeLessThanOrEqual(1);
		expect(seen.leaks).toEqual([]);
	});

	test("sends the same passage the other ways show", async ({ page }) => {
		const { seen } = await standIn(page, PERMITTED);
		await openQuiz(page);
		await inPanel(page, "Make a quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		await choice(page, "Type it").click();
		await inPanel(page, "Show the text").click();
		const shown = await page
			.getByTestId("check-text")
			.locator("p")
			.allInnerTexts();
		expect(
			shown.map((each) => each.trim().replace(/\s+/g, " ")).join("\n\n"),
		).toBe(seen.quiz[0]?.passage);
		expect(seen.leaks).toEqual([]);
	});

	test("Not now sends nothing, and the other ways still work", async ({
		page,
	}) => {
		const { seen } = await standIn(page);
		await openQuiz(page);
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		await inPanel(page, "Not now").click();
		await expect(page.getByTestId("quiz-note")).toHaveText(
			"Nothing was sent. The other ways to check yourself work as before.",
		);
		await expect(inPanel(page, "Make a quiz")).toBeFocused();
		expect(seen.quiz).toHaveLength(0);
		expect(seen.permissions).toEqual([]);

		// Asking again shows the notice again, still without sending.
		await inPanel(page, "Make a quiz").click();
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		await expect(
			panel(page).getByRole("heading", { name: "Before anything is sent" }),
		).toBeFocused();
		expect(seen.quiz).toHaveLength(0);

		// Another way works, and coming back to Quiz me asks again.
		await choice(page, "Type it").click();
		await expect(panel(page).getByRole("textbox")).toBeVisible();
		await again(page);
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		expect(seen.quiz).toHaveLength(0);
		expect(seen.leaks).toEqual([]);
	});

	test("remembers a yes on the Account, and Hide AI features removes Quiz me and withdraws it", async ({
		page,
	}) => {
		const { seen } = await standIn(page);
		await openQuiz(page);
		await inPanel(page, "Send it and make the quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		expect(seen.quiz).toHaveLength(1);
		// Permission lives on the Account, never in the retired device-wide key.
		expect(
			await page.evaluate(() => localStorage.getItem("speeedy.ai.consent")),
		).toBeNull();
		expect(seen.permissions).toEqual([
			{
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId: "acc-a",
				revision: 0,
			},
		]);

		// A second time on the same Account: no notice.
		await page.keyboard.press("Escape");
		await check(page).click();
		await choice(page, "Quiz me").click();
		await expect(inPanel(page, "Make a quiz")).toBeVisible();
		await expect(page.getByTestId("quiz-notice")).toHaveCount(0);
		await page.keyboard.press("Escape");

		const panelOfSettings = await settings(page);
		await panelOfSettings
			.getByRole("checkbox", { name: "Hide AI features", exact: true })
			.check();
		expect(
			await page.evaluate(() => localStorage.getItem("speeedy.ai.hidden")),
		).toBe("true");
		await expect
			.poll(() => seen.permissions.at(-1))
			.toEqual({ kind: "all", state: "withdrawn" });
		await page.keyboard.press("Escape");
		await check(page).click();
		await expect(choice(page, "Type it")).toBeVisible();
		await expect(choice(page, "Quiz me")).toHaveCount(0);
		await page.keyboard.press("Escape");

		// Showing it again does not bring the permission back: the notice asks.
		await (await settings(page))
			.getByRole("checkbox", { name: "Hide AI features", exact: true })
			.uncheck();
		await page.keyboard.press("Escape");
		await check(page).click();
		await choice(page, "Quiz me").click();
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		expect(seen.quiz).toHaveLength(1);
	});

	test("ignores the retired speeedy.ai.consent key and asks again when switching Accounts on one device (ticket 160)", async ({
		page,
	}) => {
		await legacyConsent(page);
		const { world, seen } = await standIn(page);
		await openQuiz(page);
		// Old localStorage yes does not bypass the notice.
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		expect(seen.quiz).toHaveLength(0);

		// First Account grants permission.
		await inPanel(page, "Send it and make the quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		await page.keyboard.press("Escape");

		// Switch to another Account on the same device: its server state has no permission yet.
		world.permissions.quiz = false;
		await page.evaluate(() => {
			const channel = new BroadcastChannel("speeedy.signed-in");
			channel.postMessage(1);
			channel.close();
		});
		await check(page).click();
		await choice(page, "Quiz me").click();
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		expect(seen.quiz).toHaveLength(1);
	});

	test("asks an existing Plus Account without an 18+ tick once in Quiz me before sending (ticket 160)", async ({
		page,
	}) => {
		const { seen } = await standIn(page, {
			plan: "plus",
			adult: false,
			usage: usageOf(14, "on", 300, { adult: false, permission: false }),
		});
		await openQuiz(page);
		const notice = page.getByTestId("quiz-notice");
		await expect(notice).toBeVisible();
		const adult = notice.getByLabel("I am 18 or older");
		await expect(adult).not.toBeChecked();
		const allowButton = inPanel(page, "Send it and make the quiz");
		await expect(allowButton).toBeDisabled();
		await adult.check();
		await expect(allowButton).toBeEnabled();
		await allowButton.click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		expect(seen.permissions).toEqual([
			{
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId: "acc-a",
				revision: 0,
				adult: true,
			},
		]);
		expect(seen.quiz).toHaveLength(1);
	});

	test("withdrawing Quiz me permission in reader settings stops later sends, including in another open tab (ticket 160)", async ({
		browser,
	}) => {
		const context = await browser.newContext();
		const tabA = await context.newPage();
		const tabB = await context.newPage();
		try {
			const shared = {
				permissions: { quiz: true, reminder: true },
			};
			const a = await standIn(tabA, { permissions: shared.permissions });
			const b = await standIn(tabB, { permissions: shared.permissions });
			// Both tabs share the same server permission state in this test.
			a.world.permissions = shared.permissions;
			b.world.permissions = shared.permissions;

			await openQuiz(tabA);
			await expect(inPanel(tabA, "Make a quiz")).toBeVisible();
			await expect(tabA.getByTestId("quiz-notice")).toHaveCount(0);

			// Tab B shares the same origin and Library, so /reader opens straight onto the document.
			await openHydrated(tabB, "/reader");
			await expect(button(tabB, "Play")).toBeVisible();
			const drawer = await settings(tabB);
			const withdraw = drawer.getByTestId("ai-withdraw-quiz");
			await expect(withdraw).toHaveText("Stop sending text for Quiz me");
			await withdraw.focus();
			await tabB.keyboard.press("Enter");
			const status = drawer.getByTestId("ai-withdraw-status");
			await expect(status).toHaveText(
				"Permission withdrawn. Quiz me will ask before sending text again.",
			);
			await expect(status).toBeFocused();
			await expect(withdraw).toHaveCount(0);
			expect(b.seen.permissions).toEqual([
				{ kind: "quiz", state: "withdrawn" },
			]);

			// Tab A reacts immediately via BroadcastChannel and shows the notice instead of sending.
			await expect(tabA.getByTestId("quiz-notice")).toBeVisible();
			expect(a.seen.quiz).toHaveLength(0);
		} finally {
			await context.close();
		}
	});

	test("reloads state and asks again when a stale grant is rejected across two tabs", async ({
		browser,
	}) => {
		const context = await browser.newContext();
		const tabA = await context.newPage();
		const tabB = await context.newPage();
		try {
			const shared = {
				permissions: { quiz: false, reminder: false },
				permissionRevisions: { quiz: 0, reminder: 0 },
			};
			const a = await standIn(tabA, shared);
			const b = await standIn(tabB, shared);
			a.world.permissions = shared.permissions;
			b.world.permissions = shared.permissions;
			a.world.permissionRevisions = shared.permissionRevisions;
			b.world.permissionRevisions = shared.permissionRevisions;

			await openQuiz(tabA);
			await expect(tabA.getByTestId("quiz-notice")).toBeVisible();

			// Another device/tab grants and withdraws before Tab A sends its revision-0 grant.
			shared.permissions.quiz = false;
			shared.permissionRevisions.quiz = 2;

			await inPanel(tabA, "Send it and make the quiz").click();
			await expect(tabA.getByTestId("quiz-notice")).toBeVisible();
			await expect(
				tabA.getByTestId("quiz-notice").getByRole("alert"),
			).toHaveText(
				"Your AI permission changed elsewhere. Check the notice and try again.",
			);
			expect(a.seen.quiz).toHaveLength(0);
			expect(a.seen.permissions[0]).toMatchObject({ revision: 0 });

			// Asking again now sends the reloaded revision (2) and succeeds.
			await inPanel(tabA, "Send it and make the quiz").click();
			await expect(tabA.getByTestId("quiz-question")).toHaveCount(5);
			expect(a.seen.permissions[1]).toMatchObject({
				accountId: "acc-a",
				revision: 2,
			});
			expect(a.seen.quiz).toHaveLength(1);
			// Tab B's standIn stayed unused (kept open to confirm no stray send).
			expect(b.seen.quiz).toHaveLength(0);
		} finally {
			await context.close();
		}
	});

	test("refuses a notice opened under Account A after switching to Account B at the same revision, reloads for B, and blocks sends without B's permission", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page, {
			accountId: "acc-a",
			permissions: { quiz: false, reminder: false },
			permissionRevisions: { quiz: 2, reminder: 0 },
		});
		await openQuiz(page);
		await expect(page.getByTestId("quiz-notice")).toBeVisible();

		// Another tab switches the browser session to Account B, which also sits at revision 2.
		world.accountId = "acc-b";
		world.permissions.quiz = false;
		world.permissionRevisions.quiz = 2;

		await inPanel(page, "Send it and make the quiz").click();
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		await expect(page.getByTestId("quiz-notice").getByRole("alert")).toHaveText(
			"Your AI permission changed elsewhere. Check the notice and try again.",
		);
		expect(seen.quiz).toHaveLength(0);
		expect(world.permissions.quiz).toBe(false);
		expect(seen.permissions[0]).toMatchObject({
			accountId: "acc-a",
			revision: 2,
		});

		// Confirming on the reloaded notice now grants for Account B and makes the quiz.
		await inPanel(page, "Send it and make the quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		expect(seen.permissions[1]).toMatchObject({
			accountId: "acc-b",
			revision: 2,
		});
		expect(seen.quiz).toHaveLength(1);

		// A panel opened when B is permitted still refuses to send if switched to unpermitted C.
		await page.keyboard.press("Escape");
		await check(page).click();
		await choice(page, "Quiz me").click();
		await expect(inPanel(page, "Make a quiz")).toBeVisible();
		world.accountId = "acc-c";
		world.permissions.quiz = false;
		world.permissionRevisions.quiz = 0;

		await inPanel(page, "Make a quiz").click();
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		expect(world.permissions.quiz).toBe(false);
		// The reloaded notice is bound to Account C, so confirming now sends acc-c / rev 0.
		await inPanel(page, "Send it and make the quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		expect(seen.permissions.at(-1)).toMatchObject({
			accountId: "acc-c",
			revision: 0,
		});
	});

	test("Hide AI hides controls immediately, reports a failed withdrawal, and keeps retry after reload", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page, PERMITTED);
		await open(page);
		world.permissionDown = true;

		const drawer = await settings(page);
		await drawer
			.getByRole("checkbox", { name: "Hide AI features", exact: true })
			.check();
		// AI hides at once on this device.
		expect(
			await page.evaluate(() => localStorage.getItem("speeedy.ai.hidden")),
		).toBe("true");
		// Withdrawal failed: one short line and a retry button stay available.
		await expect(drawer.getByTestId("ai-withdraw-problem")).toHaveText(
			"AI is hidden on this device, but permission couldn't be withdrawn. Try again.",
		);
		const retry = drawer.getByTestId("ai-withdraw-quiz");
		await expect(retry).toHaveText("Try withdrawing permission again");

		// Reload while still offline: error and retry survive reload.
		await page.reload();
		await expect(button(page, "Play")).toBeVisible();
		const reloadedDrawer = await settings(page);
		await expect(reloadedDrawer.getByTestId("ai-withdraw-problem")).toHaveText(
			"AI is hidden on this device, but permission couldn't be withdrawn. Try again.",
		);
		const retryAfterReload = reloadedDrawer.getByTestId("ai-withdraw-quiz");
		await expect(retryAfterReload).toBeVisible();

		// Back online: retrying succeeds, clears the error, and moves focus to confirmation.
		world.permissionDown = false;
		await retryAfterReload.focus();
		await page.keyboard.press("Enter");
		const status = reloadedDrawer.getByTestId("ai-withdraw-status");
		await expect(status).toHaveText(
			"Permission withdrawn. Quiz me will ask before sending text again.",
		);
		await expect(status).toBeFocused();
		await expect(reloadedDrawer.getByTestId("ai-withdraw-problem")).toHaveCount(
			0,
		);
		await expect(retryAfterReload).toHaveCount(0);
		expect(seen.permissions.at(-1)).toEqual({
			kind: "all",
			state: "withdrawn",
		});
	});

	test("shows a signed-out reader what Quiz me is and one link to sign in, and sends nothing", async ({
		page,
	}) => {
		const { seen } = await standIn(page, {
			plan: "free",
			usage: "signed_out",
		});
		await openQuiz(page);
		const signedOut = page.getByTestId("quiz-signed-out");
		await expect(signedOut).toBeVisible();
		await expect(signedOut).toContainText(
			"Five questions on what you just read",
		);
		await expect(signedOut).toContainText("3 free AI quizzes a day");
		await expect(signedOut).toContainText("pause until next month");
		await expect(signedOut).toContainText(
			"Type it, Fill in blanks and Just think are free, with no Account.",
		);
		const links = signedOut.getByRole("link");
		await expect(links).toHaveCount(1);
		await expect(links).toHaveAttribute("href", /\/account\/sign-in$/);
		await expect(page.getByTestId("quiz-notice")).toHaveCount(0);
		expect(seen.quiz).toHaveLength(0);
		// The free ways are right there.
		await choice(page, "Just think").click();
		await expect(panel(page).getByTestId("quiz-signed-out")).toHaveCount(0);
	});

	test("shows a free reader uses left and the daily reset time in their own time zone, and at the limit one link to /plus", async ({
		browser,
	}) => {
		const context = await browser.newContext({
			locale: "en-GB",
			timezoneId: "America/New_York",
		});
		const page = await context.newPage();
		try {
			const { world, seen } = await standIn(page, {
				plan: "free",
				usage: dailyUsageOf(1),
				...PERMITTED,
			});
			await openQuiz(page);
			// 00:00 UTC in America/New_York (EST, UTC-5) is 19:00.
			await expect(page.getByTestId("quiz-usage")).toHaveText(
				"2 of 3 left today. Resets at 19:00.",
			);
			await expect(inPanel(page, "Make a quiz")).toBeVisible();

			// At the daily limit: plain message, local reset time, and one link to /plus.
			world.usage = dailyUsageOf(3);
			await again(page);
			const stopped = page.getByTestId("quiz-stopped");
			await expect(stopped).toContainText(
				"That's all 3 free quizzes for today. More arrive at 19:00. Type it, Fill in blanks and Just think still work.",
			);
			await expect(page.getByTestId("quiz-usage")).toHaveText(
				"0 of 3 left today",
			);
			const links = stopped.getByRole("link");
			await expect(links).toHaveCount(1);
			await expect(links).toHaveAttribute("href", /\/plus$/);
			expect(seen.quiz).toHaveLength(0);

			// Free budget paused: plain message, no sales push, sends nothing.
			world.usage = dailyUsageOf(1, "paused");
			await again(page);
			await expect(stopped).toContainText(
				"Free quizzes are paused until next month, because this month's free AI budget is spent. Nothing was counted against you.",
			);
			await expect(stopped.getByRole("link")).toHaveCount(0);
			expect(seen.quiz).toHaveLength(0);
		} finally {
			await context.close();
		}
	});

	test("explains a pause after failed quizzes with the local reset time and no sales link", async ({
		page,
	}) => {
		const usage = dailyUsageOf(0);
		await standIn(page, {
			plan: "free",
			usage,
			...PERMITTED,
			quiz: () => [
				429,
				{ error: "ai_failure_limit", resetsAt: usage.resetsAt },
			],
		});
		await openQuiz(page);
		await inPanel(page, "Make a quiz").click();
		const stopped = page.getByTestId("quiz-stopped");
		const time = await page.evaluate(
			(at) =>
				new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(at),
			usage.resetsAt ?? 0,
		);
		await expect(stopped).toContainText(
			`Too many quizzes failed. Try again at ${time}.`,
		);
		await expect(stopped.getByRole("link")).toHaveCount(0);
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"3 of 3 left today",
		);
	});

	test("in the Android app at the free daily limit shows where Plus is sold, and no link", async ({
		page,
	}) => {
		await page.addInitScript(() => sessionStorage.setItem("speeedy:twa", "1"));
		await standIn(page, { plan: "free", usage: dailyUsageOf(3) });
		await openQuiz(page);
		const stopped = page.getByTestId("quiz-stopped");
		await expect(stopped).toContainText("That's all 3 free quizzes for today.");
		await expect(stopped).toContainText(
			"Plus is sold on the web, at speeedy.app.",
		);
		await expect(stopped.getByRole("link")).toHaveCount(0);
	});

	test("is not offered for text in another language", async ({ page }) => {
		const { seen } = await standIn(page);
		await open(page, FRENCH);
		await readFor(page, "03:10");
		await check(page).click();
		await expect(choice(page, "Type it")).toBeVisible();
		await expect(choice(page, "Quiz me")).toHaveCount(0);
		expect(seen.plan + seen.usage + seen.quiz.length).toBe(0);
	});

	test("says when the month's quizzes are used up and that the other ways work, without sending", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page, {
			usage: usageOf(300),
			...PERMITTED,
		});
		await openQuiz(page);
		const stopped = page.getByTestId("quiz-stopped");
		await expect(stopped).toContainText(
			"That's all 300 for this month. More arrive on 1 Jan. Type it, Fill in blanks and Just think still work.",
		);
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"0 of 300 left this month",
		);
		await expect(stopped.getByRole("link")).toHaveCount(0);
		expect(seen.quiz).toHaveLength(0);
		await choice(page, "Type it").click();
		await expect(panel(page).getByRole("textbox")).toBeVisible();

		// The limit reached while asking: the Worker refuses, and the date comes from the usage.
		world.usage = usageOf(299);
		world.quiz = () => {
			world.usage = usageOf(300);
			return [429, { error: "ai_limit_reached" }];
		};
		await choice(page, "Quiz me").click();
		await inPanel(page, "Make a quiz").click();
		await expect(stopped).toContainText("More arrive on 1 Jan.");
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"0 of 300 left this month",
		);
		expect(seen.quiz).toHaveLength(1);
	});

	const FAILURES: [
		code: string,
		status: number,
		line: string,
		retry: boolean,
		account?: boolean,
	][] = [
		[
			"ai_failed",
			502,
			"couldn't make a good quiz this time. Nothing was counted.",
			true,
		],
		[
			"ai_timeout",
			504,
			"The AI service took too long. Nothing was counted.",
			true,
		],
		[
			"ai_failure_limit",
			429,
			"Too many AI requests failed. Try again on 1 Jan.",
			false,
		],
		["rate_limited", 429, "That's a lot of quizzes in a short time.", true],
		[
			"too_many_in_flight",
			429,
			"Another quiz is still being made for your Account.",
			true,
		],
		["ai_budget_paused", 503, "Quiz me is paused until next month", false],
		["ai_unavailable", 503, "Quiz me isn't available right now.", false],
		["signed_out", 401, "You're signed out.", false, true],
		[
			"plus_required",
			403,
			"This Account doesn't have Plus right now",
			false,
			true,
		],
		["text_too_long", 413, "This part is too long for Quiz me.", false],
		[
			"language_unsupported",
			422,
			"doesn't work with this text's language yet.",
			false,
		],
		["bad_request", 400, "Speeedy couldn't send that request.", false],
		["cross_site", 403, "Speeedy couldn't send that request.", false],
		[
			"unsupported_media_type",
			415,
			"Speeedy couldn't send that request.",
			false,
		],
		["surprise", 500, "Something went wrong.", true],
	];

	test("gives each way it can fail one plain line, keeps the other choices, and never sends a reader to buy Plus", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page, PERMITTED);
		await openQuiz(page);
		for (const [code, status, line, retry, account] of FAILURES) {
			world.quiz = () => [status, { error: code }];
			await inPanel(page, "Make a quiz").click();
			const stopped = page.getByTestId("quiz-stopped");
			await expect(stopped, code).toContainText(line);
			await expect(
				stopped.getByRole("button", { name: "Try again" }),
			).toHaveCount(retry ? 1 : 0);
			await expect(stopped.getByRole("link"), code).toHaveCount(
				account ? 1 : 0,
			);
			if (account)
				await expect(stopped.getByRole("link")).toHaveAttribute(
					"href",
					/\/account$/,
				);
			await expect(stopped).not.toContainText(
				/buy|upgrade|get plus|sold|price/i,
			);
			// The other choices are still right there.
			for (const name of ["Type it", "Just think"])
				await expect(choice(page, name)).toBeEnabled();
			await again(page);
		}
		expect(seen.quiz).toHaveLength(FAILURES.length);

		// A retry that works: the failed one was not counted.
		world.quiz = (body, call) =>
			call === FAILURES.length + 1
				? [502, { error: "ai_failed" }]
				: [200, quizFrom(body.passage, usageOf(15))];
		await inPanel(page, "Make a quiz").click();
		await stopped(page).getByRole("button", { name: "Try again" }).click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
	});

	test("says plainly when AI is off or paused, and sends nothing", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page, {
			usage: usageOf(3, "off"),
			...PERMITTED,
		});
		await openQuiz(page);
		await expect(page.getByTestId("quiz-stopped")).toContainText(
			"Quiz me isn't available right now.",
		);
		world.usage = usageOf(3, "paused");
		await again(page);
		await expect(page.getByTestId("quiz-stopped")).toContainText(
			"paused until next month",
		);
		expect(seen.quiz).toHaveLength(0);
		await expect(
			panel(page).getByRole("button", { name: "Make a quiz" }),
		).toHaveCount(0);
	});

	test("offline: one line and Try again, never a sale, and reading goes on", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page, { usage: "down" });
		await openQuiz(page);
		const line = page.getByTestId("quiz-stopped");
		await expect(line).toContainText(
			"You're offline. Connect to the internet to make a quiz.",
		);
		await expect(line).not.toContainText(/buy|upgrade|plus/i);
		await expect(line.getByRole("link")).toHaveCount(0);
		await choice(page, "Just think").click();
		await choice(page, "Quiz me").click();
		world.usage = usageOf(14);
		await line.getByRole("button", { name: "Try again" }).click();
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		expect(seen.quiz).toHaveLength(0);
	});

	test("cancelling and closing stop the request, and a late answer never appears", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page, PERMITTED);
		await openQuiz(page);
		const release = holdQuiz(world);
		await inPanel(page, "Make a quiz").click();
		await expect.poll(() => seen.quiz.length).toBe(1);
		await inPanel(page, "Cancel").click();
		await expect.poll(() => seen.aborted).toBe(1);
		await expect(page.getByTestId("quiz-note")).toHaveText("Cancelled.");
		await expect(inPanel(page, "Make a quiz")).toBeFocused();
		release();
		await expect.poll(() => seen.answered).toBe(1);
		await expect(page.getByTestId("quiz-question")).toHaveCount(0);
		await expect(page.getByTestId("quiz-making")).toHaveCount(0);

		// Closing the panel while a quiz is being made stops it too.
		const releaseAgain = holdQuiz(world);
		await inPanel(page, "Make a quiz").click();
		await expect.poll(() => seen.quiz.length).toBe(2);
		await page.keyboard.press("Escape");
		await expect(panel(page)).toHaveCount(0);
		await expect.poll(() => seen.aborted).toBe(2);
		releaseAgain();
		await expect.poll(() => seen.answered).toBe(2);
		await expect(check(page)).toBeFocused();
		await check(page).click();
		await choice(page, "Quiz me").click();
		await expect(inPanel(page, "Make a quiz")).toBeVisible();
		await expect(page.getByTestId("quiz-question")).toHaveCount(0);
	});

	test("shows what the model wrote as plain text, and a sentence it cannot place without a link", async ({
		page,
	}) => {
		const { world } = await standIn(page, PERMITTED);
		await page.addInitScript(() => {
			(window as unknown as { __pwned?: number }).__pwned = undefined;
		});
		world.quiz = (body) => [
			200,
			quizFrom(body.passage, usageOf(15), (question, i) => {
				question.q = `<img src=x onerror="window.__pwned=1"> Question ${i + 1}?`;
				question.options = [
					"<b>Along</b> the old road",
					"<i>Over</i> the hill",
					"Under the bridge",
					"Through the town",
				];
				if (i === 2) question.evidence = "<script>window.__pwned=2</script>";
			}),
		];
		await openQuiz(page);
		await inPanel(page, "Make a quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		await expect(page.getByTestId("quiz-question").first()).toContainText(
			'<img src=x onerror="window.__pwned=1"> Question 1?',
		);
		await answerAll(page);
		const results = page.getByTestId("quiz-result");
		await expect(results).toHaveCount(5);
		await expect(results.nth(2).getByTestId("quiz-proof")).toHaveText(
			"<script>window.__pwned=2</script>",
		);
		// That sentence is not in the passage: shown, with no link.
		const jump = { name: "Go to this sentence in the text" };
		await expect(results.nth(2).getByRole("button", jump)).toHaveCount(0);
		await expect(results.nth(1).getByRole("button", jump)).toHaveCount(1);
		await expect(
			panel(page).locator(
				'img, script:not([type="application/json"][data-ai-provenance]), b, i',
			),
		).toHaveCount(0);
		expect(
			await page.evaluate(
				() => (window as unknown as { __pwned?: number }).__pwned,
			),
		).toBeUndefined();
	});

	test("works by keyboard alone", async ({ page }) => {
		const { world } = await standIn(page);
		await openQuiz(page);
		await choice(page, "Quiz me").focus();
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		await expect(choice(page, "Quiz me")).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(
			panel(page).getByRole("link", { name: "How Quiz me handles your text" }),
		).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(inPanel(page, "Send it and make the quiz")).toBeFocused();
		const release = holdQuiz(world);
		await page.keyboard.press("Enter");
		await expect(inPanel(page, "Cancel")).toBeFocused();
		release();
		await expect(
			panel(page).getByRole("heading", { name: "AI quiz", exact: true }),
		).toBeFocused();
		for (let i = 0; i < 5; i++) {
			await page.keyboard.press("Tab");
			await page.keyboard.press("Space");
		}
		await expect(page.getByTestId("quiz-progress")).toHaveText(
			"5 of 5 answered",
		);
		await page.keyboard.press("Tab");
		await expect(inPanel(page, "See my result")).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(
			panel(page).getByRole("heading", { name: "AI quiz answers" }),
		).toBeFocused();
		// Every answer was right: the suggested speed comes first, and is not taken by the walk.
		await page.keyboard.press("Tab");
		await expect(inPanel(page, "Use 260 WPM")).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(
			panel(page)
				.getByRole("button", { name: "Go to this sentence in the text" })
				.first(),
		).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(panel(page)).toHaveCount(0);
		await expect(button(page, "Undo jump")).toBeVisible();
	});

	test("names its parts for a screen reader", async ({ page }) => {
		await standIn(page);
		await openQuiz(page);
		await expect(
			panel(page).getByRole("group", { name: "How to check yourself" }),
		).toBeVisible();
		await expect(
			panel(page).getByRole("region", { name: "Before anything is sent" }),
		).toBeVisible();
		await inPanel(page, "Send it and make the quiz").click();
		await expect(
			panel(page).getByRole("group", { name: /^1\. Question 1/ }),
		).toBeVisible();
		await expect(panel(page).getByRole("radio")).toHaveCount(20);
		await answerAll(page);
		await expect(panel(page).getByRole("list")).toBeVisible();
		await expect(panel(page).getByRole("listitem")).toHaveCount(5);
	});
});

const stopped = (page: Page) => page.getByTestId("quiz-stopped");

/** Every screen of Quiz me, with `step` run on each: signed out, free limit, notice, making, question, results. */
async function walk(
	page: Page,
	world: World,
	step: (name: string) => Promise<void>,
) {
	world.usage = "signed_out";
	await again(page);
	await expect(page.getByTestId("quiz-signed-out")).toBeVisible();
	await step("signed-out reader");
	world.usage = dailyUsageOf(3);
	await again(page);
	await expect(stopped(page)).toBeVisible();
	await step("free daily limit");
	world.usage = usageOf(14);
	await again(page);
	await expect(page.getByTestId("quiz-notice")).toBeVisible();
	await step("notice");
	const release = holdQuiz(world);
	await inPanel(page, "Send it and make the quiz").click();
	await expect(page.getByTestId("quiz-making")).toBeVisible();
	await step("making");
	release();
	await expect(page.getByTestId("quiz-question")).toHaveCount(5);
	await step("question");
	await answerAll(page);
	await expect(page.getByTestId("quiz-score")).toBeVisible();
	await step("results");
}

const families: Family[] = ["speeedy", "editorial", "cozy"];
for (const family of families) {
	for (const appearance of ["light", "dark"] as const) {
		test(`every screen fits 320px, keeps still and passes axe in ${family} ${appearance}`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 320, height: 640 });
			await page.emulateMedia({ reducedMotion: "reduce" });
			await saveTheme(page, family, appearance);
			const { world } = await standIn(page);
			await openQuiz(page);
			await walk(page, world, async (name) => {
				await settled(page);
				await expect(
					panel(page).getByText(AI_ACCURACY, { exact: true }),
					name,
				).toBeVisible();
				await expect(choice(page, "Quiz me")).toHaveAttribute(
					"aria-pressed",
					"true",
				);
				expect(
					await panel(page).evaluate((el) => el.scrollWidth - el.clientWidth),
					name,
				).toBe(0);
				expect(await visibleMotion(page), name).toBe(0);
				for (const each of await panel(page).getByRole("button").all()) {
					const box = await each.boundingBox();
					expect(box?.height ?? 0, name).toBeGreaterThanOrEqual(43.5);
					expect(box?.x ?? -1, name).toBeGreaterThanOrEqual(0);
					expect((box?.x ?? 0) + (box?.width ?? 0), name).toBeLessThanOrEqual(
						320,
					);
				}
				for (const each of await panel(page).locator("label.option").all()) {
					expect(
						(await each.boundingBox())?.height ?? 0,
						name,
					).toBeGreaterThanOrEqual(43.5);
				}
				expect(
					(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
					name,
				).toEqual([]);
			});
			// Four choices become two by two on a phone.
			const tops = await panel(page)
				.getByRole("group", { name: "How to check yourself" })
				.getByRole("button")
				.evaluateAll((buttons) =>
					buttons.map((el) => el.getBoundingClientRect().top),
				);
			expect(new Set(tops).size).toBe(tops.length > 3 ? 2 : 1);
		});

		test(`every screen passes axe at 1280px in ${family} ${appearance}`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 1280, height: 800 });
			await saveTheme(page, family, appearance);
			const { world } = await standIn(page);
			await openQuiz(page);
			await walk(page, world, async (name) => {
				await settled(page);
				await expect(
					panel(page).getByText(AI_ACCURACY, { exact: true }),
					name,
				).toBeVisible();
				await expect(choice(page, "Quiz me")).toHaveAttribute(
					"aria-pressed",
					"true",
				);
				expect(
					(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
					name,
				).toEqual([]);
			});
		});
	}
}

test("fits 320px in a Custom Theme with reduced motion", async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await page.emulateMedia({ reducedMotion: "reduce" });
	await saveTheme(page, "cozy", "light");
	await page.addInitScript(() => {
		const theme = {
			id: "held-1",
			name: "Cream",
			family: "cozy",
			picks: { light: { paper: "#fffbee" }, dark: {} },
		};
		localStorage.setItem(
			"speeedy.customThemes",
			JSON.stringify({ activeId: theme.id, saved: [theme] }),
		);
	});
	const { world } = await standIn(page);
	await openQuiz(page);
	await walk(page, world, async (name) => {
		await settled(page);
		await expect(panel(page)).toHaveCSS(
			"background-color",
			"rgb(255, 251, 238)",
		);
		expect(
			await panel(page).evaluate((el) => el.scrollWidth - el.clientWidth),
			name,
		).toBe(0);
		expect(await visibleMotion(page), name).toBe(0);
		expect(
			(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
			name,
		).toEqual([]);
	});
});
