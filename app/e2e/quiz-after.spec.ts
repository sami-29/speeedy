import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import {
	AI_ACCURACY,
	answerAll,
	button,
	captureEvents,
	check,
	choice,
	databaseNames,
	eventsNamed,
	holdQuiz,
	inPanel,
	openQuiz,
	PERMITTED,
	panel,
	standIn,
	storedQuizzes,
	storedResults,
	TAGS,
	usageOf,
	visibleMotion,
} from "./quiz-world.ts";
import { settings } from "./settings-panel.ts";
import { type Family, saveTheme } from "./theme.ts";

// What happens after the quiz: bad questions, a suggested speed, quizzes kept on the device and
// the scores over time (ticket 118).

const result = (page: Page, i: number) =>
	page.getByTestId("quiz-result").nth(i);
const score = (page: Page) => page.getByTestId("quiz-score");
const wpm = (page: Page) => page.getByTestId("wpm");

/** Makes a quiz from a reader who has said yes before, and answers it with `right` right. */
async function takeQuiz(page: Page, right: number) {
	await openQuiz(page);
	await inPanel(page, "Make a quiz").click();
	await expect(page.getByTestId("quiz-question")).toHaveCount(5);
	await answerAll(page, right);
	await expect(score(page)).toBeVisible();
}

/** Throws question `i` out for a reason. */
async function throwOut(page: Page, i: number, reason: string) {
	await result(page, i).getByRole("button", { name: "Bad question" }).click();
	await result(page, i).getByRole("button", { name: reason }).click();
}

/** Reads on for three minutes, from the paused reader or the one that kept playing. */
async function readAgain(page: Page) {
	if (await button(page, "Play").isVisible())
		await button(page, "Play").click();
	await expect(button(page, "Pause")).toBeVisible();
	await page.clock.fastForward("03:10");
	await button(page, "Pause").click();
	await expect(check(page)).toBeVisible();
}

test.describe("Quiz me, after the quiz", () => {
	test("throws a question out for a reason: the score and the speed follow, only the reason is sent, and the score is saved on leaving", async ({
		page,
	}) => {
		const { seen } = await standIn(page, PERMITTED);
		const sent = await captureEvents(page);
		await takeQuiz(page, 2);

		await expect(score(page)).toHaveText("2 of 5 right");
		// 40% right: a speed 10% slower is offered, and nothing has changed yet.
		const offer = page.getByTestId("quiz-speed");
		await expect(offer).toContainText("230 WPM, down from your 250");
		await expect(wpm(page)).toHaveText("250 WPM");

		// The reasons are a group, opened by the control that asked for them.
		await result(page, 3).getByRole("button", { name: "Bad question" }).click();
		const why = page.getByTestId("quiz-why");
		await expect(why.getByRole("button")).toHaveText([
			"The answer is wrong",
			"It's unclear",
			"It isn't in the text",
			"Keep it",
		]);
		await expect(
			why.getByRole("button", { name: "The answer is wrong" }),
		).toBeFocused();
		await why.getByRole("button", { name: "Keep it" }).click();
		await expect(
			result(page, 3).getByRole("button", { name: "Bad question" }),
		).toBeFocused();

		await throwOut(page, 3, "It isn't in the text");
		await expect(result(page, 3)).toContainText(
			"Thrown out: it isn't in the text. It isn't counted.",
		);
		await expect(
			result(page, 3).getByRole("button", { name: "Put it back" }),
		).toBeFocused();
		// 2 of 4 right is 50%: the suggestion goes away.
		await expect(score(page)).toHaveText("2 of 4 right");
		await expect(page.getByTestId("quiz-thrown-count")).toHaveText(
			"Questions thrown out: 1. They aren't counted.",
		);
		await expect(offer).toHaveCount(0);

		await result(page, 3).getByRole("button", { name: "Put it back" }).click();
		await expect(score(page)).toHaveText("2 of 5 right");
		await expect(offer).toBeVisible();
		await throwOut(page, 4, "It's unclear");
		await expect(score(page)).toHaveText("2 of 4 right");

		// Nothing is saved or sent until the reader leaves.
		expect(await storedResults(page)).toEqual([]);
		expect(eventsNamed(sent, "quiz_bad_question")).toEqual([]);
		await inPanel(page, "Keep reading").click();
		await expect(panel(page)).toHaveCount(0);

		await expect.poll(() => storedResults(page)).toHaveLength(1);
		const [saved] = await storedResults(page);
		expect(saved?.kind).toBe("quiz-me");
		expect(Object.keys(saved?.scores ?? {}).sort()).toEqual([
			"comprehension",
			"wpm",
		]);
		expect(saved?.scores.comprehension).toBe(50);
		// The speed read at the passage: words over the minutes played, about 250.
		expect(saved?.scores.wpm).toBeGreaterThan(200);
		expect(saved?.scores.wpm).toBeLessThan(300);

		await expect
			.poll(() => eventsNamed(sent, "quiz_bad_question"))
			.toEqual([{ reason: "unclear" }]);
		expect(eventsNamed(sent, "quiz_finished")).toEqual([
			{ score_band: "41-79" },
		]);
		// No text anywhere: not the questions, not the passage.
		expect(JSON.stringify(sent)).not.toMatch(/traveller|Question/);
		expect(seen.leaks).toEqual([]);
	});

	test("saves nothing, and suggests nothing, when every question is thrown out", async ({
		page,
	}) => {
		await standIn(page, PERMITTED);
		const sent = await captureEvents(page);
		await takeQuiz(page, 1);
		for (let i = 0; i < 5; i++) await throwOut(page, i, "It's unclear");
		await expect(score(page)).toHaveText(
			"Every question was thrown out, so there is no score.",
		);
		await expect(page.getByTestId("quiz-speed")).toHaveCount(0);
		await inPanel(page, "Keep reading").click();
		await expect
			.poll(() => eventsNamed(sent, "quiz_bad_question"))
			.toHaveLength(5);
		expect(await storedResults(page)).toEqual([]);
		expect(eventsNamed(sent, "quiz_finished")).toEqual([]);
	});

	test("offers a faster speed after a perfect score, takes it only when accepted, and Undo brings the old one back", async ({
		page,
	}) => {
		await standIn(page, PERMITTED);
		await takeQuiz(page, 5);
		await expect(score(page)).toHaveText("5 of 5 right");
		await expect(page.getByTestId("quiz-speed")).toContainText(
			"260 WPM, up from your 250",
		);
		await expect(wpm(page)).toHaveText("250 WPM");

		await inPanel(page, "Use 260 WPM").click();
		await expect(wpm(page)).toHaveText("260 WPM");
		const set = page.getByTestId("quiz-speed-set");
		await expect(set).toContainText("Your speed is now 260 WPM.");
		await expect(page.getByTestId("quiz-speed")).toHaveCount(0);

		await inPanel(page, "Undo: back to 250 WPM").click();
		await expect(wpm(page)).toHaveText("250 WPM");
		await expect(page.getByTestId("quiz-speed")).toBeVisible();

		await inPanel(page, "Use 260 WPM").click();
		await inPanel(page, "Keep reading").click();
		// The speed stays where the reader put it, and the score is saved at the speed read.
		await expect(wpm(page)).toHaveText("260 WPM");
		await expect.poll(() => storedResults(page)).toHaveLength(1);
		expect((await storedResults(page))[0]?.scores.comprehension).toBe(100);
	});

	test("offers a slower speed after a poor score, and leaves a middling score alone", async ({
		page,
	}) => {
		await standIn(page, PERMITTED);
		await takeQuiz(page, 2);
		await inPanel(page, "Use 230 WPM").click();
		await expect(wpm(page)).toHaveText("230 WPM");
		await inPanel(page, "Close").click();
		await expect(wpm(page)).toHaveText("230 WPM");

		await readAgain(page);
		await check(page).click();
		await choice(page, "Quiz me").click();
		// A quiz kept on this device is offered again; this one is made new.
		await inPanel(page, "Make a quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		await answerAll(page, 3);
		await expect(score(page)).toHaveText("3 of 5 right");
		await expect(page.getByTestId("quiz-speed")).toHaveCount(0);
	});

	test("keeps a quiz being answered, or marked, when the reader tries another way and comes back", async ({
		page,
	}) => {
		const { seen } = await standIn(page, PERMITTED);
		await openQuiz(page);
		await inPanel(page, "Make a quiz").click();
		const questions = page.getByTestId("quiz-question");
		await expect(questions).toHaveCount(5);
		await questions.nth(0).getByRole("radio").nth(0).check();
		await questions.nth(1).getByRole("radio").nth(1).check();
		await expect(page.getByTestId("quiz-progress")).toHaveText(
			"2 of 5 answered",
		);

		await choice(page, "Type it").click();
		await expect(page.getByTestId("quiz-me")).toBeHidden();
		await panel(page).getByRole("textbox").fill("what I remember");
		await choice(page, "Quiz me").click();
		await expect(page.getByTestId("quiz-progress")).toHaveText(
			"2 of 5 answered",
		);
		await expect(questions.nth(1).getByRole("radio").nth(1)).toBeChecked();

		await answerAll(page, 3);
		await throwOut(page, 4, "It's unclear");
		await choice(page, "Just think").click();
		await choice(page, "Quiz me").click();
		await expect(score(page)).toHaveText("3 of 4 right");
		await expect(result(page, 4)).toContainText("Thrown out");
		// Not a request more, and not a second quiz kept.
		expect(seen.quiz).toHaveLength(1);
		expect(await storedQuizzes(page)).toHaveLength(1);
		// Leaving the panel through the other way saved nothing yet.
		expect(await storedResults(page)).toEqual([]);
		await inPanel(page, "Close").click();
		await expect.poll(() => storedResults(page)).toHaveLength(1);
		expect((await storedResults(page))[0]?.scores.comprehension).toBe(75);
	});

	test("after Cancel the counter never reads one too high", async ({
		page,
	}) => {
		const { world } = await standIn(page, PERMITTED);
		await openQuiz(page);
		const usage = page.getByTestId("quiz-usage");
		await expect(usage).toHaveText(/^286 of 300 left/);
		const release = holdQuiz(world);
		await inPanel(page, "Make a quiz").click();
		// The Worker has reserved the action while it works.
		world.usage = usageOf(15);
		await inPanel(page, "Cancel").click();
		await expect(usage).toHaveText(/^286 of 300 left/);

		// The Worker gives it back a little after the cancel: until then a read says 15.
		await page.clock.fastForward(1_100);
		await expect(usage).toHaveText(/^286 of 300 left/);
		await page.clock.fastForward(1_100);
		await expect(usage).toHaveText(/^286 of 300 left/);
		world.usage = usageOf(14);
		await page.clock.fastForward(1_100);
		await expect(usage).toHaveText(/^286 of 300 left/);
		release();
	});

	test("after Cancel the count of an action another tab used shows once it has had time to settle", async ({
		page,
	}) => {
		const { world } = await standIn(page, PERMITTED);
		await openQuiz(page);
		const usage = page.getByTestId("quiz-usage");
		holdQuiz(world);
		await inPanel(page, "Make a quiz").click();
		world.usage = usageOf(15);
		await inPanel(page, "Cancel").click();
		await expect(usage).toHaveText(/^286 of 300 left/);
		for (let i = 0; i < 4; i++) {
			await page.clock.fastForward(1_100);
			await expect(usage).toHaveText(/^286 of 300 left/);
		}
		await page.clock.fastForward(1_100);
		await expect(usage).toHaveText(/^285 of 300 left/);
	});

	test("says on the signed-out reader's view that Quiz me uses AI", async ({
		page,
	}) => {
		const { seen } = await standIn(page, {
			plan: "free",
			usage: "signed_out",
		});
		await openQuiz(page);
		const signedOut = page.getByTestId("quiz-signed-out");
		await expect(signedOut).toContainText("written by an AI service");
		expect(seen.quiz).toHaveLength(0);
	});
});

test.describe("Saved quizzes", () => {
	test("opens a quiz again offline: no plan check, no notice, no action, and a second try is not saved", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page, PERMITTED);
		const sent = await captureEvents(page);
		await takeQuiz(page, 3);
		const proofs = await page.getByTestId("quiz-proof").allTextContents();
		await inPanel(page, "Close").click();
		await expect.poll(() => storedResults(page)).toHaveLength(1);
		expect(await storedQuizzes(page)).toHaveLength(1);

		// The connection goes, and the reader's consent with it: nothing may be asked of either.
		world.plan = "down";
		world.usage = "down";
		await page.evaluate(() => localStorage.removeItem("speeedy.ai.consent"));
		await readAgain(page);
		await check(page).click();
		await choice(page, "Quiz me").click();
		await expect(page.getByTestId("quiz-stopped")).toContainText(
			"You're offline",
		);
		const saved = page.getByTestId("quiz-saved");
		await expect(saved).toContainText("3 of 5 right");
		await expect(saved).toContainText("The traveller");
		await expect(saved).toContainText("Opening one is free");

		const asked = {
			plan: seen.plan,
			usage: seen.usage,
			quiz: seen.quiz.length,
		};
		await saved.getByRole("button").first().click();
		await expect(
			panel(page).getByRole("heading", { name: "AI quiz answers" }),
		).toBeFocused();
		await expect(
			panel(page).getByText(AI_ACCURACY, { exact: true }),
		).toHaveCount(1);
		await expect(page.getByTestId("quiz-me")).toHaveAttribute(
			"data-ai-generated",
			"true",
		);
		await expect(page.getByTestId("quiz-notice")).toHaveCount(0);
		await expect(score(page)).toHaveText("3 of 5 right");
		await expect(page.getByTestId("quiz-proof")).toHaveText(proofs);
		await expect(result(page, 3)).toContainText("Not quite.");
		// A scored quiz is read as it was: nothing to throw out, nothing to suggest.
		await expect(
			page.getByRole("button", { name: "Bad question" }),
		).toHaveCount(0);
		await expect(page.getByTestId("quiz-speed")).toHaveCount(0);
		expect({
			plan: seen.plan,
			usage: seen.usage,
			quiz: seen.quiz.length,
		}).toEqual(asked);

		// Answering it again is saved nowhere.
		await inPanel(page, "Answer it again").click();
		await expect(page.getByTestId("quiz-again-note")).toHaveText(
			"A second try isn't saved. Your first score stays as it was.",
		);
		await answerAll(page, 5);
		await expect(score(page)).toHaveText("5 of 5 right");
		await inPanel(page, "Keep reading").click();
		await expect(panel(page)).toHaveCount(0);
		await page.clock.fastForward(500);
		expect(await storedResults(page)).toHaveLength(1);
		expect(eventsNamed(sent, "quiz_finished")).toHaveLength(1);
		const [kept] = await storedQuizzes(page);
		expect(JSON.stringify(kept?.data)).toContain('"right":3');
		expect(seen.leaks).toEqual([]);
	});

	test("a finished quiz is saved once when the page is hidden for good, and not again on coming back", async ({
		page,
	}) => {
		const sent = await captureEvents(page);
		await standIn(page, PERMITTED);
		await takeQuiz(page, 3);
		await expect(score(page)).toHaveText("3 of 5 right");
		expect(await storedResults(page)).toEqual([]);

		// The tab closes, or goes into the back/forward cache, on the results.
		const hide = () =>
			page.evaluate(() =>
				window.dispatchEvent(
					new PageTransitionEvent("pagehide", { persisted: true }),
				),
			);
		await hide();
		await expect.poll(() => storedResults(page)).toHaveLength(1);
		expect((await storedResults(page))[0]?.scores.comprehension).toBe(60);

		// Back from the cache, hidden again, then left: still one result.
		await page.evaluate(() =>
			window.dispatchEvent(
				new PageTransitionEvent("pageshow", { persisted: true }),
			),
		);
		await hide();
		await inPanel(page, "Keep reading").click();
		await expect(panel(page)).toHaveCount(0);
		await page.clock.fastForward(500);
		expect(await storedResults(page)).toHaveLength(1);
		await expect.poll(() => eventsNamed(sent, "quiz_finished").length).toBe(1);
	});

	test("a quiz left unanswered can be opened again, and its first score is saved then", async ({
		page,
	}) => {
		const { seen } = await standIn(page, PERMITTED);
		await openQuiz(page);
		await inPanel(page, "Make a quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		await inPanel(page, "Close").click();
		expect(await storedResults(page)).toEqual([]);

		const [made] = await storedQuizzes(page);
		const readAt = (made?.data as { wpm: number } | undefined)?.wpm;
		expect(readAt).toBeGreaterThan(200);

		// Read on much faster: the quiz keeps the speed of its own passage.
		for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowUp");
		await expect(wpm(page)).not.toHaveText("250 WPM");
		await readAgain(page);
		await check(page).click();
		await choice(page, "Quiz me").click();
		await expect(page.getByTestId("quiz-saved")).toContainText(
			"not scored yet",
		);
		await page.getByTestId("quiz-saved-open").click();
		await expect(
			panel(page).getByRole("heading", { name: "AI quiz", exact: true }),
		).toBeFocused();
		await expect(
			panel(page).getByText(AI_ACCURACY, { exact: true }),
		).toHaveCount(1);
		await answerAll(page, 4);
		await expect(score(page)).toHaveText("4 of 5 right");
		await inPanel(page, "Close").click();
		await expect.poll(() => storedResults(page)).toHaveLength(1);
		const [saved] = await storedResults(page);
		expect(saved?.scores.comprehension).toBe(80);
		expect(saved?.scores.wpm).toBe(readAt);
		// One quiz, one action: it was never made twice.
		expect(seen.quiz).toHaveLength(1);
	});

	test("goes with its document, survives Undo, and is not offered when AI features are hidden", async ({
		page,
	}) => {
		await standIn(page, PERMITTED);
		await takeQuiz(page, 3);
		await inPanel(page, "Close").click();
		expect(await storedQuizzes(page)).toHaveLength(1);
		// Its own database: the Library was not changed to make room for it.
		expect(await databaseNames(page)).toEqual(
			expect.arrayContaining(["speeedy-ai-cache", "speeedy-library"]),
		);

		// Hide AI features: the quiz is not offered.
		await (await settings(page))
			.getByRole("checkbox", { name: "Hide AI features", exact: true })
			.check();
		await page.keyboard.press("Escape");
		await readAgain(page);
		await check(page).click();
		await expect(choice(page, "Quiz me")).toHaveCount(0);
		await inPanel(page, "Close").click();

		await page.goto("/library");
		const row = page.getByRole("button", { name: /^Delete / });
		await row.first().click();
		await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
		await page.clock.fastForward(1_000);
		expect(await storedQuizzes(page)).toHaveLength(1);
		await page.getByRole("button", { name: "Undo" }).click();
		await page.clock.fastForward(8_000);
		expect(await storedQuizzes(page)).toHaveLength(1);

		await page
			.getByRole("button", { name: /^Delete / })
			.first()
			.click();
		await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
		await page.clock.fastForward(6_500);
		await expect(page.getByRole("button", { name: "Undo" })).toBeHidden();
		await expect.poll(() => storedQuizzes(page)).toEqual([]);
	});

	test("shows the proving sentence without a link when the text no longer holds it", async ({
		page,
	}) => {
		await standIn(page, PERMITTED);
		await takeQuiz(page, 3);
		await inPanel(page, "Close").click();
		// The kept place is altered, as if the document were not the text the quiz came from.
		await page.evaluate(async () => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open("speeedy-ai-cache");
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const tx = db.transaction("items", "readwrite");
			const store = tx.objectStore("items");
			const all = await new Promise<
				{ data: { places: ({ block: number; offset: number } | null)[] } }[]
			>((resolve) => {
				const request = store.getAll();
				request.onsuccess = () => resolve(request.result);
			});
			for (const item of all) {
				item.data.places = item.data.places.map((each) =>
					each ? { block: each.block, offset: each.offset + 4 } : each,
				);
				store.put(item);
			}
			await new Promise((resolve) => {
				tx.oncomplete = resolve;
			});
			db.close();
		});
		await readAgain(page);
		await check(page).click();
		await choice(page, "Quiz me").click();
		await page.getByTestId("quiz-saved-open").click();
		await expect(page.getByTestId("quiz-proof")).toHaveCount(5);
		await expect(
			panel(page).getByRole("button", {
				name: "Go to this sentence in the text",
			}),
		).toHaveCount(0);
	});

	test("opens a legacy saved quiz that has no provenance record (ticket 160)", async ({
		page,
	}) => {
		const { world } = await standIn(page, PERMITTED);
		await takeQuiz(page, 4);
		await inPanel(page, "Close").click();
		// Strip `provenance` to mirror a quiz saved before ticket 160.
		await page.evaluate(async () => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open("speeedy-ai-cache");
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const tx = db.transaction("items", "readwrite");
			const store = tx.objectStore("items");
			const all = await new Promise<{ data: Record<string, unknown> }[]>(
				(resolve) => {
					const request = store.getAll();
					request.onsuccess = () => resolve(request.result);
				},
			);
			for (const item of all) {
				delete item.data.provenance;
				store.put(item);
			}
			await new Promise((resolve) => {
				tx.oncomplete = resolve;
			});
			db.close();
		});
		world.usage = "down";
		await readAgain(page);
		await check(page).click();
		await choice(page, "Quiz me").click();
		await page.getByTestId("quiz-saved-open").click();
		await expect(
			panel(page).getByRole("heading", { name: "AI quiz answers" }),
		).toBeFocused();
		await expect(score(page)).toHaveText("4 of 5 right");
		await expect(
			panel(page).getByText(AI_ACCURACY, { exact: true }),
		).toHaveCount(1);
		await expect(page.getByTestId("quiz-me")).toHaveAttribute(
			"data-ai-generated",
			"true",
		);
		const prov = JSON.parse(
			(await page.locator("script[data-ai-provenance]").textContent()) ?? "{}",
		);
		expect(prov).toMatchObject({ aiGenerated: true, kind: "quiz" });
	});
});

test.describe("The Training page", () => {
	test("shows Quiz me's scores in their own trend, apart from the Drills", async ({
		page,
	}) => {
		await standIn(page, PERMITTED);
		await takeQuiz(page, 4);
		await inPanel(page, "Close").click();
		await expect.poll(() => storedResults(page)).toHaveLength(1);

		await page.goto("/training");
		const section = page.getByTestId("quiz-me-trend");
		await expect(section).toBeVisible();
		await expect(page.getByTestId("quiz-me-count")).toHaveText(
			"Quizzes on this device: 1",
		);
		const row = page.getByTestId("quiz-me-row");
		await expect(row).toHaveCount(1);
		await expect(row).toContainText("80%");
		await expect(page.getByRole("heading", { name: "Quiz me" })).toBeVisible();
		// The Drills do not count it as one of theirs.
		await expect(
			page.getByTestId("hub-sprints").getByTestId("hub-latest"),
		).toContainText("No result yet.");
	});

	test("shows Quiz me's scores and saved quizzes only while its flag is on", async ({
		page,
	}) => {
		await standIn(page, PERMITTED);
		await takeQuiz(page, 4);
		await inPanel(page, "Close").click();
		await expect.poll(() => storedResults(page)).toHaveLength(1);
		await expect.poll(() => storedQuizzes(page)).toHaveLength(1);

		// No config on the next loads: the trend and the saved quiz are out of sight.
		await page.evaluate(() => localStorage.setItem("e2e.ai", "off"));
		await page.goto("/training");
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await expect(page.getByTestId("hub-quiz-me")).toHaveCount(0);
		await expect(page.getByTestId("quiz-me-trend")).toHaveCount(0);

		// Kept all the while: back on, both are there again.
		await page.evaluate(() => localStorage.removeItem("e2e.ai"));
		await page.goto("/training");
		await expect(page.getByTestId("quiz-me-trend")).toBeVisible();
		expect(await storedQuizzes(page)).toHaveLength(1);
	});

	test("shows no Quiz me section before a first quiz", async ({ page }) => {
		await page.goto("/training");
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await expect(page.getByTestId("hub-quiz-me")).toHaveCount(0);
	});
});

/** Every screen this ticket adds, with `step` run on each. */
async function walkAfter(page: Page, step: (name: string) => Promise<void>) {
	await openQuiz(page);
	await inPanel(page, "Make a quiz").click();
	await expect(page.getByTestId("quiz-question")).toHaveCount(5);
	// Two right of five is 40%: a slower speed is offered.
	await answerAll(page, 2);
	await expect(page.getByTestId("quiz-speed")).toBeVisible();
	await step("results with a speed suggestion");
	const first = result(page, 0);
	await first.getByRole("button", { name: "Bad question" }).click();
	await expect(page.getByTestId("quiz-why")).toBeVisible();
	await step("reasons for a bad question");
	await first.getByRole("button", { name: "It's unclear" }).click();
	await expect(first.getByTestId("quiz-thrown")).toBeVisible();
	await step("a question thrown out");
	await inPanel(page, "Use 230 WPM").click();
	await expect(page.getByTestId("quiz-speed-set")).toBeVisible();
	await step("the speed taken, with Undo");
	// The quiz is kept, offered again, and opens as it was answered.
	await inPanel(page, "Close").click();
	await readAgain(page);
	await check(page).click();
	await choice(page, "Quiz me").click();
	await expect(page.getByTestId("quiz-saved")).toBeVisible();
	await step("saved quizzes");
	await page.getByTestId("quiz-saved-open").first().click();
	await expect(page.getByTestId("quiz-review-note")).toBeVisible();
	await step("a saved quiz opened");
}

const families: Family[] = ["speeedy", "editorial", "cozy"];
for (const family of families) {
	for (const appearance of ["light", "dark"] as const) {
		test(`the screens after the quiz fit 320px, keep still and pass axe in ${family} ${appearance}`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 320, height: 640 });
			await page.emulateMedia({ reducedMotion: "reduce" });
			await saveTheme(page, family, appearance);
			await standIn(page, PERMITTED);
			await walkAfter(page, async (name) => {
				await settled(page);
				expect(
					await panel(page).evaluate((el) => el.scrollWidth - el.clientWidth),
					name,
				).toBe(0);
				expect(await visibleMotion(page), name).toBe(0);
				// Every button is at least 44px tall and inside the 320px screen.
				const boxes = await panel(page)
					.getByRole("button")
					.evaluateAll((buttons) =>
						buttons.map((el) => {
							const { height, left, right } = el.getBoundingClientRect();
							return { height, left, right };
						}),
					);
				for (const box of boxes) {
					expect(box.height, name).toBeGreaterThanOrEqual(43.5);
					expect(box.left, name).toBeGreaterThanOrEqual(0);
					expect(box.right, name).toBeLessThanOrEqual(320);
				}
				expect(
					(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
					name,
				).toEqual([]);
			});
		});

		test(`the screens after the quiz pass axe at 1280px in ${family} ${appearance}`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 1280, height: 800 });
			await saveTheme(page, family, appearance);
			await standIn(page, PERMITTED);
			await walkAfter(page, async (name) => {
				await settled(page);
				expect(
					(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
					name,
				).toEqual([]);
			});
		});
	}
}
