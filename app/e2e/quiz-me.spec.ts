import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { type AiState, type AiUsage, planSnapshot } from "@speeedy/contracts";
import { openHydrated } from "./hydrated.ts";
import { settled } from "./motion.ts";
import { settings } from "./settings-panel.ts";
import { type Family, saveTheme } from "./theme.ts";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** `The traveller p4s2 ...` is the 3rd sentence of the 5th paragraph, 15 words each. */
const sentence = (p: number, s: number) =>
	`The traveller p${p}s${s} walked along the old road and saw that the river was wide.`;
const paragraph = (p: number) =>
	Array.from({ length: 7 }, (_, s) => sentence(p, s)).join(" ");
// 30 paragraphs of 105 words: 12 minutes at 250 WPM, enough for every flow below.
const TRAVEL = Array.from({ length: 30 }, (_, p) => paragraph(p)).join("\n\n");
const FRENCH = Array.from({ length: 30 }, (_, p) =>
	Array.from(
		{ length: 7 },
		(_, s) =>
			`Le voyageur p${p}s${s} marchait le long de la vieille route et il a vu que la rivière était large.`,
	).join(" "),
).join("\n\n");

const PLUS = planSnapshot({
	entitlement: { plan: "plus", status: "active" },
});
const FREE = planSnapshot(null);
const RESETS = Date.UTC(2027, 0, 1);
const usageOf = (used: number, state: AiState = "on"): AiUsage => ({
	used,
	limit: 60,
	resetsAt: RESETS,
	state,
});

type Body = { passage: string; language: string };
type World = {
	plan: "plus" | "free" | "down";
	usage: AiUsage | "down";
	quiz: (body: Body, call: number) => [number, unknown];
	/** The quiz route answers when this settles. */
	hold?: Promise<void>;
};

const sentencesOf = (passage: string) =>
	[...passage.matchAll(/The traveller p\d+s\d+ [^.]*\./g)].map(
		(found) => found[0],
	);

/** Five questions whose proving sentences are in `passage`. */
function quizFrom(
	passage: string,
	usage: AiUsage,
	twist: (question: Record<string, unknown>, i: number) => void = () => {},
) {
	const found = sentencesOf(passage);
	const picks = [0, 3, 10, 17, found.length - 1];
	return {
		questions: picks.map((at, i) => {
			const evidence = found[at] ?? "";
			const question: Record<string, unknown> = {
				q: `Question ${i + 1}: which road did traveller ${/p\d+s\d+/.exec(evidence)?.[0]} walk along?`,
				options: [
					"Along the old road",
					"Over the hill",
					"Under the bridge",
					"Through the town",
				],
				answer: 0,
				evidence,
			};
			twist(question, i);
			return question;
		}),
		usage,
	};
}

/** A stand-in for the Worker: the plan, the usage and the quiz route. Nothing leaves the page. */
async function standIn(page: Page, start: Partial<World> = {}) {
	const world: World = {
		plan: "plus",
		usage: usageOf(14),
		quiz: (body) => [200, quizFrom(body.passage, usageOf(15))],
		...start,
	};
	const seen = {
		plan: 0,
		usage: 0,
		quiz: [] as Body[],
		answered: 0,
		aborted: 0,
		/** Requests that carried the reader's text anywhere but the quiz route. */
		leaks: [] as string[],
	};
	await page.route("**/api/plan", async (route) => {
		seen.plan++;
		if (world.plan === "down") return route.abort();
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(world.plan === "plus" ? PLUS : FREE),
		});
	});
	await page.route("**/api/ai/usage", async (route) => {
		seen.usage++;
		if (world.usage === "down") return route.abort();
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(world.usage),
		});
	});
	await page.route("**/api/ai/quiz", async (route) => {
		const body = route.request().postDataJSON() as Body;
		seen.quiz.push(body);
		await world.hold;
		const [status, answer] = world.quiz(body, seen.quiz.length);
		try {
			await route.fulfill({
				status,
				contentType: "application/json",
				body: JSON.stringify(answer),
			});
		} catch {
			// The page gave up on the request: that is the point of some tests.
		}
		seen.answered++;
	});
	page.on("requestfailed", (request) => {
		if (request.url().endsWith("/api/ai/quiz")) seen.aborted++;
	});
	page.on("request", (request) => {
		if (request.url().endsWith("/api/ai/quiz")) return;
		if ((request.postData() ?? "").includes("The traveller"))
			seen.leaks.push(request.url());
	});
	return { world, seen };
}

/** Holds the quiz route's answer until the returned function is called. */
function holdQuiz(world: World) {
	let release = () => {};
	world.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	return () => {
		release();
		world.hold = undefined;
	};
}

/** The reader has said yes before, on this device. */
async function consented(page: Page) {
	await page.addInitScript(() =>
		localStorage.setItem("speeedy.ai.consent", "true"),
	);
}

const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
const check = (page: Page) => page.getByTestId("check-open");
const panel = (page: Page) => page.getByTestId("check-panel");
const inPanel = (page: Page, name: string) =>
	panel(page).getByRole("button", { name, exact: true });
const choice = (page: Page, name: string) => inPanel(page, name);

async function open(page: Page, text = TRAVEL) {
	await page.clock.install();
	await openHydrated(page, "/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await button(page, "Start").click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await expect(button(page, "Play")).toBeVisible();
}

async function readFor(page: Page, time: string) {
	await button(page, "Play").click();
	await expect(button(page, "Pause")).toBeVisible();
	await page.clock.fastForward(time);
	await button(page, "Pause").click();
	await expect(button(page, "Play")).toBeVisible();
}

async function placeWord(page: Page): Promise<number> {
	const text = (await page.getByTestId("word-count").textContent()) ?? "";
	return Number(text.split("/")[0]?.replace(/[^\d]/g, ""));
}

/** Reads for three minutes, opens Check yourself and chooses Quiz me. */
async function openQuiz(page: Page) {
	await open(page);
	await readFor(page, "03:10");
	await check(page).click();
	await choice(page, "Quiz me").click();
}

/** Leaves Quiz me and comes back, so it looks at the plan and the usage afresh. */
async function again(page: Page) {
	await choice(page, "Type it").click();
	await choice(page, "Quiz me").click();
}

async function answerAll(page: Page, right = 3) {
	const questions = page.getByTestId("quiz-question");
	await expect(questions).toHaveCount(5);
	for (let i = 0; i < 5; i++) {
		await questions
			.nth(i)
			.getByRole("radio")
			.nth(i < right ? 0 : 1)
			.check();
	}
	await inPanel(page, "See my result").click();
}

/** The word number a proving sentence starts at, from its own marker. */
const wordOf = (evidence: string) => {
	const [, p, s] = /p(\d+)s(\d+)/.exec(evidence) ?? [];
	return Number(p) * 105 + Number(s) * 15 + 1;
};

const visibleMotion = (page: Page) =>
	panel(page).evaluate(
		(el) =>
			el
				.getAnimations({ subtree: true })
				.filter((each) => Number(each.effect?.getComputedTiming().duration) > 1)
				.length,
	);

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

		// The notice comes first, and nothing has been sent.
		const notice = page.getByTestId("quiz-notice");
		await expect(notice).toBeVisible();
		await expect(notice).toContainText(
			"an AI service in the EU, through OpenRouter",
		);
		await expect(notice).toContainText("isn't stored");
		await expect(notice).toContainText("isn't used for training");
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"14 of 60 used this month. More arrive on 1 Jan.",
		);
		await expect(
			panel(page).getByText("AI can be wrong.", { exact: false }),
		).toBeVisible();
		// Choosing Quiz me never moves the keyboard.
		await expect(choice(page, "Quiz me")).toBeFocused();
		expect(seen.quiz).toHaveLength(0);

		const release = holdQuiz(world);
		await inPanel(page, "Send it and make the quiz").click();
		await expect(page.getByTestId("quiz-making")).toHaveText(
			"Making your quiz. It can take a little while.",
		);
		await expect(inPanel(page, "Cancel")).toBeFocused();
		await expect.poll(() => seen.quiz.length).toBe(1);
		release();

		await expect(
			panel(page).getByRole("heading", { name: "Your quiz" }),
		).toBeFocused();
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
			panel(page).getByRole("heading", { name: "Your answers" }),
		).toBeFocused();
		await expect(page.getByTestId("quiz-score")).toHaveText("3 of 5 right");
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"15 of 60 used this month. More arrive on 1 Jan.",
		);
		const results = page.getByTestId("quiz-result");
		await expect(results).toHaveCount(5);
		// "Don't offer this again" belongs to the first step only.
		await expect(
			panel(page).getByRole("button", { name: "Don't offer this again" }),
		).toHaveCount(0);
		const proofs = await page.getByTestId("quiz-proof").allTextContents();
		expect(proofs).toEqual(sentencesOfPicks(seen.quiz[0]?.passage ?? ""));
		await expect(results.nth(0)).toContainText("Right.");
		await expect(results.nth(3)).toContainText("Not quite.");
		await expect(results.nth(3)).toContainText("You chose: Over the hill");
		await expect(results.nth(3)).toContainText(
			"The answer: Along the old road",
		);
		await expect(
			panel(page).getByText("AI can be wrong.", { exact: false }).first(),
		).toBeVisible();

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
		const { seen } = await standIn(page);
		await consented(page);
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
		expect(
			await page.evaluate(() => localStorage.getItem("speeedy.ai.consent")),
		).toBeNull();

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

	test("remembers a yes, and Hide AI features removes Quiz me and withdraws it", async ({
		page,
	}) => {
		const { seen } = await standIn(page);
		await openQuiz(page);
		await inPanel(page, "Send it and make the quiz").click();
		await expect(page.getByTestId("quiz-question")).toHaveCount(5);
		expect(seen.quiz).toHaveLength(1);
		expect(
			await page.evaluate(() => localStorage.getItem("speeedy.ai.consent")),
		).toBe("true");

		// A second time on this device: no notice.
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
			await page.evaluate(() => [
				localStorage.getItem("speeedy.ai.hidden"),
				localStorage.getItem("speeedy.ai.consent"),
			]),
		).toEqual(["true", "false"]);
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

	test("shows a free reader the Plus label, what it does and one link, and sends nothing", async ({
		page,
	}) => {
		const { seen } = await standIn(page, { plan: "free" });
		await openQuiz(page);
		const free = page.getByTestId("quiz-free");
		await expect(free).toBeVisible();
		await expect(free).toContainText("Plus");
		await expect(free).toContainText("Five questions on what you just read");
		await expect(free).toContainText(
			"Type it, Fill in blanks and Just think are free.",
		);
		const links = free.getByRole("link");
		await expect(links).toHaveCount(1);
		await expect(links).toHaveAttribute("href", /\/plus$/);
		await expect(page.getByTestId("quiz-notice")).toHaveCount(0);
		expect(seen.usage).toBe(0);
		expect(seen.quiz).toHaveLength(0);
		// The free ways are right there.
		await choice(page, "Just think").click();
		await expect(panel(page).getByTestId("quiz-free")).toHaveCount(0);
	});

	test("in the Android app a free reader gets the line about where Plus is sold, and no link", async ({
		page,
	}) => {
		await page.addInitScript(() => sessionStorage.setItem("speeedy:twa", "1"));
		await standIn(page, { plan: "free" });
		await openQuiz(page);
		const free = page.getByTestId("quiz-free");
		await expect(free).toContainText(
			"Plus is sold on the web, at speeedy.app.",
		);
		await expect(free.getByRole("link")).toHaveCount(0);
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
		const { world, seen } = await standIn(page, { usage: usageOf(60) });
		await consented(page);
		await openQuiz(page);
		const stopped = page.getByTestId("quiz-stopped");
		await expect(stopped).toContainText(
			"That's all 60 for this month. More arrive on 1 Jan. Type it, Fill in blanks and Just think still work.",
		);
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"60 of 60 used this month",
		);
		await expect(stopped.getByRole("link")).toHaveCount(0);
		expect(seen.quiz).toHaveLength(0);
		await choice(page, "Type it").click();
		await expect(panel(page).getByRole("textbox")).toBeVisible();

		// The limit reached while asking: the Worker refuses, and the date comes from the usage.
		world.usage = usageOf(59);
		world.quiz = () => {
			world.usage = usageOf(60);
			return [429, { error: "ai_limit_reached" }];
		};
		await choice(page, "Quiz me").click();
		await inPanel(page, "Make a quiz").click();
		await expect(stopped).toContainText("More arrive on 1 Jan.");
		await expect(page.getByTestId("quiz-usage")).toHaveText(
			"60 of 60 used this month",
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
		const { world, seen } = await standIn(page);
		await consented(page);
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
		const { world, seen } = await standIn(page, { usage: usageOf(3, "off") });
		await consented(page);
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
		const { world, seen } = await standIn(page, { plan: "down" });
		await openQuiz(page);
		const line = page.getByTestId("quiz-stopped");
		await expect(line).toContainText(
			"You're offline. Connect to the internet to make a quiz.",
		);
		await expect(line).not.toContainText(/buy|upgrade|plus/i);
		await expect(line.getByRole("link")).toHaveCount(0);
		await choice(page, "Just think").click();
		await choice(page, "Quiz me").click();
		world.plan = "plus";
		await line.getByRole("button", { name: "Try again" }).click();
		await expect(page.getByTestId("quiz-notice")).toBeVisible();
		expect(seen.quiz).toHaveLength(0);

		// The usage route failing is just as plain.
		world.usage = "down";
		await again(page);
		await expect(line).toContainText("You're offline.");
	});

	test("cancelling and closing stop the request, and a late answer never appears", async ({
		page,
	}) => {
		const { world, seen } = await standIn(page);
		await consented(page);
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
		const { world } = await standIn(page);
		await consented(page);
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
		await expect(results.nth(2).getByRole("button")).toHaveCount(0);
		await expect(results.nth(1).getByRole("button")).toHaveCount(1);
		await expect(panel(page).locator("img, script, b, i")).toHaveCount(0);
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
		await expect(inPanel(page, "Send it and make the quiz")).toBeFocused();
		const release = holdQuiz(world);
		await page.keyboard.press("Enter");
		await expect(inPanel(page, "Cancel")).toBeFocused();
		release();
		await expect(
			panel(page).getByRole("heading", { name: "Your quiz" }),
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
			panel(page).getByRole("heading", { name: "Your answers" }),
		).toBeFocused();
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

/** The proving sentences the stand-in picks from a passage, in order. */
function sentencesOfPicks(passage: string) {
	const found = sentencesOf(passage);
	return [0, 3, 10, 17, found.length - 1].map((at) => found[at] ?? "");
}

const stopped = (page: Page) => page.getByTestId("quiz-stopped");

/** Every screen of Quiz me, with `step` run on each: free, limit, notice, making, question, results. */
async function walk(
	page: Page,
	world: World,
	step: (name: string) => Promise<void>,
) {
	world.plan = "free";
	await again(page);
	await expect(page.getByTestId("quiz-free")).toBeVisible();
	await step("free reader");
	world.plan = "plus";
	world.usage = usageOf(60);
	await again(page);
	await expect(stopped(page)).toBeVisible();
	await step("limit reached");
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
