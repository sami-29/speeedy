import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { planSnapshot } from "@speeedy/contracts";
import { BENCHMARK_PASSAGES } from "../src/lib/training/benchmark/passages.ts";
import { DRILL_PASSAGES } from "../src/lib/training/drills/passages.ts";
import { settled } from "./motion.ts";

type Passage = (typeof DRILL_PASSAGES)[number];

/**
 * Opens a drill page once it has hydrated, with its clock frozen so a run takes no real time.
 * Axe needs real timers, so its test opens with `fake: false`.
 */
async function open(page: Page, path: string, { fake = true } = {}) {
	if (fake) await page.clock.install();
	await page.goto(path);
	await expect(page.getByTestId("drill")).toHaveAttribute("data-ready", "true");
	if (fake) await page.clock.pauseAt(new Date(Date.now() + 5_000));
}

const phase = (page: Page) => page.getByTestId("drill");
const speed = (page: Page) => page.getByRole("spinbutton", { name: /^Speed/ });
const width = (page: Page) =>
	page.getByRole("spinbutton", { name: /^Words per flash/ });
const ramp = (page: Page) =>
	page.getByRole("checkbox", { name: /Warm-up ramp/ });

async function setNumber(field: ReturnType<typeof speed>, value: number) {
	await field.fill(String(value));
	await field.press("Enter");
}

/** The passage on screen, found by the title in the run's caption. */
async function shownPassage(page: Page): Promise<Passage> {
	const caption = await page.getByTestId("drill-passage").textContent();
	const found = DRILL_PASSAGES.find((passage) =>
		caption?.includes(passage.title),
	);
	if (!found) throw new Error(`not a built-in passage: ${caption}`);
	return found;
}

/** Plays the passage to its end on the frozen clock. */
async function playThrough(page: Page) {
	await page.clock.runFor(120_000);
	await expect(phase(page)).toHaveAttribute("data-phase", "quiz");
}

/** Answers every question: the first `right` rightly, the rest wrongly. */
async function answer(
	page: Page,
	prefix: string,
	passage: Passage,
	right: number,
) {
	const questions = page.getByTestId(`${prefix}-question`);
	const count = await questions.count();
	expect(count).toBeGreaterThan(0);
	for (let i = 0; i < count; i++) {
		const fieldset = questions.nth(i);
		const asked = ((await fieldset.locator("legend").textContent()) ?? "")
			.replace(/^\s*\d+\.\s*/, "")
			.trim();
		const known = passage.questions.find((q) => q.q === asked);
		if (!known) throw new Error(`unknown question: ${asked}`);
		const wanted =
			i < right
				? known.options[known.correct]
				: known.options.find((_, o) => o !== known.correct);
		await fieldset
			.locator("label", { hasText: wanted as string })
			.first()
			.click();
	}
	await page.getByTestId(`${prefix}-submit`).click();
	return count;
}

const rowsIn = <T = unknown>(page: Page, store: string) =>
	page.evaluate(
		(name) =>
			new Promise<T[]>((resolve, reject) => {
				const open = indexedDB.open("speeedy-library");
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const all = open.result.transaction(name).objectStore(name).getAll();
					all.onsuccess = () => resolve(all.result);
					all.onerror = () => reject(all.error);
				};
			}),
		store,
	);

const stored = (page: Page) =>
	rowsIn<{ kind: string; scores: Record<string, number> }>(
		page,
		"trainingResults",
	);

test.describe("the /training hub", () => {
	test("lists the three drills, each with a link and no result yet", async ({
		page,
	}) => {
		await page.goto("/training");
		await expect(
			page.getByRole("heading", { level: 1, name: "Training." }),
		).toBeVisible();
		for (const [id, href] of [
			["benchmark", "/reading-speed-test"],
			["sprints", "/training/sprints"],
			["chunk-width", "/training/chunk-width"],
		] as const) {
			const row = page.getByTestId(`hub-${id}`);
			await expect(row.getByRole("link")).toHaveAttribute("href", href);
			await expect(row.getByTestId("hub-latest")).toContainText(
				"No result yet.",
			);
		}
		await page.getByTestId("hub-sprints").getByRole("link").click();
		await expect(page).toHaveURL(/\/training\/sprints$/);
		await expect(page.getByTestId("drill-start")).toBeEnabled();
	});

	test("underlines the header's Training link on the hub and on each drill page", async ({
		page,
	}) => {
		const link = page
			.getByRole("navigation", { name: "Main" })
			.getByRole("link", { name: "Training", exact: true });
		for (const path of [
			"/training",
			"/training/sprints",
			"/training/chunk-width",
		]) {
			await page.goto(path);
			await expect(link).toHaveAttribute("aria-current", /^(page|true)$/);
			await expect(link).toHaveCSS("text-decoration-line", "underline");
		}
		await page.goto("/stats");
		await expect(link).not.toHaveAttribute("aria-current", /./);
	});

	test("shows the Benchmark's latest score after a test", async ({ page }) => {
		await page.clock.install();
		await page.goto("/reading-speed-test");
		await expect(page.getByTestId("benchmark")).toHaveAttribute(
			"data-ready",
			"true",
		);
		await page.clock.pauseAt(new Date(Date.now() + 5_000));
		await page.getByTestId("benchmark-start").click();
		const text =
			(await page.getByTestId("benchmark-passage").textContent())?.trim() ?? "";
		const passage = BENCHMARK_PASSAGES.find((each) =>
			text.startsWith(each.text.slice(0, 40)),
		);
		if (!passage) throw new Error("not a built-in passage");
		await page.clock.fastForward(60_000);
		await page.getByTestId("benchmark-done").click();
		await answer(page, "benchmark", passage, 7);
		await expect(page.getByTestId("benchmark-saved")).toBeVisible();
		await expect(page.getByTestId("benchmark-comprehension")).toHaveText("70");
		await expect(page.getByTestId("benchmark-row")).toHaveCount(1);
		const wpm = await page.getByTestId("benchmark-wpm").textContent();

		await page.goto("/training");
		const latest = page.getByTestId("hub-benchmark").getByTestId("hub-latest");
		await expect(latest).toContainText(`${wpm} WPM`);
		await expect(latest).toContainText("70% comprehension");
	});
});

async function checkCourse(page: Page, name: string) {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 320, height: 800 });
	await settled(page);
	await page.evaluate(() => document.fonts.ready);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		320,
	);
	const audit = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
		.analyze();
	expect(audit.violations, name).toEqual([]);
	if (!process.env.SHOTS) return;
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
		await expect(page.locator("html")).toHaveAttribute(
			"data-scheme",
			colorScheme,
		);
		for (const width of [320, 390, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			// The header drops links in response to the resize.
			await expect
				.poll(() => page.evaluate(() => document.documentElement.scrollWidth))
				.toBe(width);
			await page.screenshot({
				path: `${process.env.SHOTS}/${name}-${colorScheme}-${width}.png`,
				fullPage: true,
			});
		}
	}
	await page.setViewportSize({ width: 320, height: 800 });
}

test("the Course keeps a completed Benchmark and opens Lesson 2", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 320, height: 800 });
	const check = (name: string) => checkCourse(page, name);

	await page.goto("/training");
	const hub = page.getByTestId("hub-course");
	await expect(hub).toContainText("Lesson 1");
	await check("training");
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
	await page.context().setOffline(true);
	await hub.getByRole("link").press("Enter");
	const rows = page.locator("main ol > li");
	await expect(rows).toHaveCount(7);
	await expect(rows.first()).toHaveAttribute("aria-current", "step");
	const start = page.getByRole("link", { name: "Start Lesson 1" });
	await expect(start).toBeVisible();
	await check("course");
	await start.press("Enter");
	await expect(page).toHaveURL(/\/training\/course\/1$/);
	await expect(page.getByTestId("benchmark-start")).toBeEnabled();
	await check("lesson-1");
	await page.getByTestId("benchmark-start").press("Enter");
	await expect(page.getByTestId("benchmark-passage")).toBeVisible();
	await page.clock.install();
	await page.reload();
	await expect(page.getByTestId("benchmark-start")).toBeEnabled();
	expect(await stored(page)).toEqual([]);
	await page.getByTestId("benchmark-start").press("Enter");
	const text =
		(await page.getByTestId("benchmark-passage").textContent())?.trim() ?? "";
	const index = BENCHMARK_PASSAGES.findIndex((each) =>
		text.startsWith(each.text.slice(0, 40)),
	);
	expect([0, 1, 2]).toContain(index);
	await page.clock.fastForward(60_000);
	await page.getByTestId("benchmark-done").press("Enter");
	await answer(page, "benchmark", BENCHMARK_PASSAGES[index], 7);
	await expect(page.getByTestId("benchmark-saved")).toBeVisible();
	await expect(page.getByRole("heading", { name: "Sources" })).toBeVisible();
	await check("lesson-1-result");
	const results = await stored(page);
	expect(results).toHaveLength(2);
	const wpm = results.find((row) => row.kind === "benchmark")?.scores.wpm;
	expect(wpm).toBeGreaterThan(0);
	expect(results.find((row) => row.kind === "lesson")?.scores).toEqual({
		lesson: 1,
		passage: index,
		wpm,
		comprehension: 70,
	});
	await page.getByRole("link", { name: "Back to the Course" }).press("Enter");
	await expect(rows.first()).toContainText("70% right");
	await expect(
		rows.first().getByRole("link", { name: /Do it again/ }),
	).toBeVisible();
	await expect(rows.nth(1)).toHaveAttribute("aria-current", "step");
	await page.reload();
	await expect(rows.nth(1)).toHaveAttribute("aria-current", "step");
	await check("course-done");
	await page.goto("/training");
	await expect(hub).toContainText("Lesson 2");
	await expect(page.getByTestId("hub-benchmark")).toContainText(
		"70% comprehension",
	);
});

test("Lesson 2 counts reading offline and only Done finishes it", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 320, height: 568 });
	await page.goto("/library");
	await page
		.getByRole("textbox", { name: "Text to read" })
		.fill("My first line. Saved here for later. One more line.");
	await page.getByRole("button", { name: "Start", exact: true }).click();
	const word = page.getByTestId("word");
	await expect(word).toHaveText("My");
	await page.keyboard.press("ArrowRight");
	await expect(word).toHaveText("Saved");
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
	await page.goto("/training/course");
	await page.context().setOffline(true);
	await page.getByRole("link", { name: "Start Lesson 2" }).press("Enter");
	const start = page.getByRole("button", { name: "Open in reader" });
	const done = page.getByRole("button", { name: "Done", exact: true });
	const takeaway = page.getByRole("heading", { name: "What to remember" });
	await start.press("Enter");
	await expect(done).toBeVisible();
	await page.reload();
	await expect(word).toHaveText("Saved");
	await expect(done).toHaveCount(0);
	await page.goto("/training/course/2");
	await start.press("Enter");
	await page.getByRole("button", { name: "Back to Lesson" }).press("Enter");
	await expect(start).toBeVisible();
	await expect(takeaway).toHaveCount(0);
	expect(await stored(page)).toEqual([]);

	await start.press("Enter");
	await expect(done).toBeVisible();
	await expect(done).not.toBeFocused();
	await expect(page.getByText(/Left Arrow/)).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Back one sentence" }),
	).toHaveAttribute("aria-keyshortcuts", "ArrowLeft");
	await settled(page);
	const audit = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
		.analyze();
	expect(audit.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		320,
	);
	await page.getByRole("button", { name: "Play", exact: true }).press("Enter");
	await expect(done).toBeHidden();
	await expect(page.getByText(/Left Arrow/)).toBeHidden();
	await expect(word).toBeInViewport({ ratio: 1 });
	await expect(word).not.toHaveText("Fold");
	await page.getByRole("button", { name: "Pause", exact: true }).press("Enter");
	await expect(done).toBeVisible();
	await expect(done).not.toBeFocused();
	await done.press("Enter");
	await expect(page).toHaveURL(/\/training\/course\/2$/);
	await expect(takeaway).toBeVisible();
	expect(await stored(page)).toMatchObject([
		{ kind: "lesson", scores: { lesson: 2 } },
	]);
	await page.getByRole("link", { name: "Back to the Course" }).press("Enter");
	await expect(page.locator("main ol > li").nth(1)).toContainText("Done");
	await page.goto("/reader");
	await expect(word).toHaveText("Saved");
	expect(await rowsIn(page, "documents")).toHaveLength(1);
	expect(await rowsIn(page, "contents")).toHaveLength(1);
	const sessions = await rowsIn<{ activeMs: number }>(page, "sessions");
	expect(sessions).toMatchObject([{ documentId: null }]);
	expect(sessions[0]?.activeMs).toBeGreaterThan(0);
});

const coursePlus = planSnapshot({
	entitlement: { plan: "plus", status: "active" },
});
const offer = "Lessons 3 to 7 come with Plus.";
const connect = "Connect to the internet to open Lessons 3 to 7";

test("the Course checks before offering Plus and guards a Lesson opened by address", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const main = page.locator("main");
	const retry = page.getByRole("button", { name: "Try again" });
	const pending = Promise.withResolvers<void>();
	let online = false;
	await page.route("**/api/plan", async (route) => {
		await pending.promise;
		return online ? route.fulfill({ json: planSnapshot(null) }) : route.abort();
	});
	await page.goto("/training/course");
	await expect(main.getByText("Start Lesson 1")).toBeVisible();
	await expect(main).not.toContainText(offer);
	await expect(main).not.toContainText(connect);
	await expect(main.getByText("Start Lesson 3")).toHaveCount(0);
	await checkCourse(page, "course-checking");
	pending.resolve();
	await expect(main).toContainText(connect);
	await expect(main.locator('a[href="/plus"]')).toHaveCount(0);
	await checkCourse(page, "course-offline");
	online = true;
	await retry.press("Enter");
	await expect(main).toContainText(offer);
	await expect(main.locator('a[href="/plus"]')).toHaveCount(1);
	await expect(main.getByText(/Start Lesson [3-7]/)).toHaveCount(0);
	await checkCourse(page, "course-free");
	// With both free Lessons done, Training doesn't name a locked one as next.
	await saveLessons(page, [
		{
			id: "one",
			completedAt: 100,
			scores: { lesson: 1, wpm: 200, comprehension: 70, passage: 0 },
		},
		{ id: "two", completedAt: 200, scores: { lesson: 2 } },
	]);
	await page.goto("/training");
	await expect(page.getByTestId("hub-course")).toContainText(offer);
	await expect(page.getByTestId("hub-course")).not.toContainText("Next is");
	await page.goto("/training/course/3");
	await expect(main).toContainText(offer);
	await expect(phase(page)).toHaveCount(0);
	await checkCourse(page, "locked");
	await page.goto("/training/course?ref=twa");
	await expect(main).toContainText("Plus is sold on the web, at speeedy.app.");
	await expect(main.locator('a[href="/plus"]')).toHaveCount(0);
	await checkCourse(page, "course-android");
});

type LessonRow = {
	id: string;
	completedAt: number;
	scores: Record<string, number>;
};

// Lessons 1 and 2 as done, with a comprehension score only in the first.
const FIRST_LESSONS: LessonRow[] = [
	{
		id: "1",
		completedAt: 100,
		scores: { lesson: 1, wpm: 200, comprehension: 70, passage: 0 },
	},
	{ id: "2", completedAt: 100, scores: { lesson: 2 } },
];

test("Lesson 3 keeps both Drill scores and its own", async ({ page }) => {
	test.setTimeout(180_000);
	await page.route("**/api/plan", (route) =>
		route.fulfill({ json: coursePlus }),
	);
	await page.goto("/training/course");
	const main = page.locator("main");
	const rows = main.locator("ol > li");
	await expect(main.getByText("Start Lesson 3")).toBeVisible();
	await page.evaluate(() =>
		localStorage.setItem(
			"speeedy.training",
			JSON.stringify({ chunkWidth: 4, wpm: 600, ramp: true }),
		),
	);
	await saveLessons(page, FIRST_LESSONS);
	await page.reload();
	await expect(rows.nth(2)).toHaveAttribute("aria-current", "step");
	await expect(main).not.toContainText(offer);
	await checkCourse(page, "course-plus");
	await main.getByText("Start Lesson 3").press("Enter");
	const start = page.getByTestId("drill-start");
	await expect(start).toBeEnabled();
	await expect(main).toContainText("220 WPM");
	await checkCourse(page, "lesson-3");
	await page.clock.install();
	await page.clock.pauseAt(new Date(Date.now() + 5000));
	await start.press("Enter");
	const first = await shownPassage(page);
	await playThrough(page);
	await answer(page, "drill", first, 3);
	await expect(start).toBeEnabled();
	await expect(main).toContainText("264 WPM");
	await start.press("Enter");
	const second = await shownPassage(page);
	expect(second.id).not.toBe(first.id);
	await playThrough(page);
	await answer(page, "drill", second, 2);
	await expect(main.getByText("What to remember")).toBeVisible();
	await page.clock.resume();
	const results = await stored(page);
	const runs = results
		.filter((r) => r.kind === "sprints")
		.sort((a, b) => a.scores.setWpm - b.scores.setWpm);
	expect(runs).toHaveLength(2);
	const held = runs[0].scores.wpm,
		missed = runs[1].scores.wpm;
	await expect(main).toContainText(
		`at ${held} WPM and fewer than three at ${missed} WPM`,
	);
	expect(results.find((r) => r.scores.lesson === 3)?.scores).toMatchObject({
		heldWpm: held,
		missedWpm: missed,
		wpm: missed,
		comprehension: 40,
	});
	await checkCourse(page, "lesson-3-result");
	await main.getByText("Start Lesson 4").press("Enter");
	await expect(start).toBeEnabled();
	await expect(main).toContainText("200 WPM");
});

test("Lesson 4 keeps its Drill and Lesson scores after Plus ends", async ({
	page,
}) => {
	test.setTimeout(180_000);
	let plan = coursePlus;
	await page.route("**/api/plan", (route) => route.fulfill({ json: plan }));
	await page.goto("/training/course");
	const main = page.locator("main");
	const rows = main.locator("ol > li");
	const start = page.getByTestId("drill-start");
	await expect(main.getByText("Start Lesson 3")).toBeVisible();
	await page.evaluate(() =>
		localStorage.setItem(
			"speeedy.training",
			JSON.stringify({ chunkWidth: 4, wpm: 600, ramp: true }),
		),
	);
	await saveLessons(page, [
		...FIRST_LESSONS,
		{
			id: "3",
			completedAt: 200,
			scores: {
				lesson: 3,
				heldWpm: 220,
				missedWpm: 264,
				wpm: 264,
				comprehension: 40,
			},
		},
	]);
	await page.reload();
	await main.getByText("Start Lesson 4").press("Enter");
	await expect(start).toBeEnabled();
	await expect(main).toContainText("200 WPM");
	await checkCourse(page, "lesson-4");
	plan = planSnapshot({ entitlement: { plan: "plus", status: "ended" } });
	await page.clock.install();
	await page.clock.pauseAt(new Date(Date.now() + 5000));
	await start.press("Enter");
	const pairs = await shownPassage(page);
	await expect(page.getByTestId("word")).toHaveText(
		pairs.text.split(/\s+/).slice(0, 2).join(" "),
	);
	await playThrough(page);
	await answer(page, "drill", pairs, 3);
	await expect(main).toContainText("60% right, down from 70% in Lesson 1");
	await page.clock.resume();
	await checkCourse(page, "lesson-4-result");
	const all = await stored(page);
	expect(all.find((r) => r.kind === "chunk-width")?.scores).toMatchObject({
		chunkWidth: 2,
		setWpm: 200,
		ramp: 0,
	});
	expect(all.find((r) => r.scores.lesson === 4)?.scores).toMatchObject({
		baseline: 70,
		comprehension: 60,
	});
	expect(
		await page.evaluate(() =>
			JSON.parse(localStorage.getItem("speeedy.training") ?? "null"),
		),
	).toEqual({ chunkWidth: 4, wpm: 600, ramp: true });
	await main.getByText("Back to the Course").press("Enter");
	await expect(main).toContainText(offer);
	await expect(rows.nth(2)).toContainText("40% right");
	await expect(rows.nth(3)).toContainText("60% right");
	for (const row of [2, 3])
		await expect(rows.nth(row).getByText(/Do it again/)).toHaveCount(0);
	await expect(main.locator("[aria-current=step]")).toHaveCount(0);
	await checkCourse(page, "course-ended");
	await page.goto("/training/course/4");
	await expect(main).toContainText(offer);
	await expect(start).toHaveCount(0);
});

async function saveLessons(page: Page, rows: LessonRow[]) {
	await page.evaluate(async (saved) => {
		const open = indexedDB.open("speeedy-library");
		await new Promise<void>((resolve, reject) => {
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const transaction = open.result.transaction(
					"trainingResults",
					"readwrite",
				);
				for (const row of saved)
					transaction
						.objectStore("trainingResults")
						.put({ kind: "lesson", ...row });
				transaction.oncomplete = () => {
					open.result.close();
					resolve();
				};
				transaction.onerror = () => reject(transaction.error);
			};
		});
	}, rows);
}

test("Lesson 7 draws the other passage and sets the first and last results side by side", async ({
	page,
}) => {
	test.setTimeout(180_000);
	await page.route("**/api/plan", (route) =>
		route.fulfill({ json: coursePlus }),
	);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 320, height: 800 });
	const main = page.locator("main");
	const rows = main.locator("ol > li");
	const compare = main.getByTestId("course-compare");
	const lesson7 = {
		id: "seven",
		completedAt: 200,
		scores: { lesson: 7, wpm: 200, comprehension: 70, passage: 3 },
	};
	await page.goto("/training/course");
	await expect(main.getByText("Start Lesson 1")).toBeVisible();

	// Lesson 7 first: no comparison, and Lesson 1 stays open.
	await saveLessons(page, [lesson7]);
	await page.reload();
	await expect(main.getByTestId("course-compare-note")).toContainText(
		"no Lesson 1 result",
	);
	await expect(rows.first()).toHaveAttribute("aria-current", "step");
	await expect(compare).toHaveCount(0);
	await checkCourse(page, "course-compare-needs-lesson-1");

	await saveLessons(page, [
		{
			id: "one",
			completedAt: 100,
			scores: { lesson: 1, wpm: 200, comprehension: 70, passage: 0 },
		},
	]);
	await page.reload();
	await expect(compare).toBeVisible();
	await expect(main.getByTestId("course-compare-1")).toContainText("200 WPM");
	await expect(main.getByTestId("course-compare-1")).toContainText("70% right");
	await expect(main.getByTestId("course-compare-1")).toContainText("Lesson 1,");
	await expect(main.getByTestId("course-verdict")).toContainText(
		"about the same",
	);
	await expect(main).toContainText("Two short passages can’t prove much");
	await checkCourse(page, "course-compare");

	// The saved Lesson 7 used passage 3, so this run reads passage 4, then the next reads 3.
	await rows
		.nth(6)
		.getByRole("link", { name: /Do it again/ })
		.press("Enter");
	await expect(page).toHaveURL(/\/training\/course\/7$/);
	await page.clock.install();
	await page.reload();
	const start = page.getByTestId("benchmark-start");
	await expect(start).toBeEnabled();
	const shown = async () => {
		const text =
			(await page.getByTestId("benchmark-passage").textContent())?.trim() ?? "";
		return BENCHMARK_PASSAGES.findIndex((each) =>
			text.startsWith(each.text.slice(0, 40)),
		);
	};
	await start.press("Enter");
	expect(await shown()).toBe(4);
	await page.clock.fastForward(60_000);
	await page.getByTestId("benchmark-done").press("Enter");
	await answer(page, "benchmark", BENCHMARK_PASSAGES[4], 3);
	await expect(page.getByTestId("benchmark-saved")).toBeVisible();
	const latest = (await stored(page)).find(
		(row) => row.scores.lesson === 7 && row.scores.passage === 4,
	);
	expect(latest?.scores.comprehension).toBe(30);
	await page.getByRole("link", { name: "Back to the Course" }).press("Enter");
	await expect(main.getByTestId("course-compare-7")).toContainText(
		`${latest?.scores.wpm} WPM`,
	);
	await expect(main.getByTestId("course-compare-7")).toContainText("30% right");
	await expect(main.getByTestId("course-verdict")).toHaveText(
		"Your last result is faster than your first, but you understood less.",
	);
	await checkCourse(page, "course-compare-faster-less");

	await page.goto("/training/course/7");
	await expect(start).toBeEnabled();
	await start.press("Enter");
	expect(await shown()).toBe(3);
});

test.describe("speed sprints", () => {
	test("runs a passage on the stage, asks questions, saves the result and plots it", async ({
		page,
	}) => {
		await open(page, "/training/sprints");
		await expect(page.getByTestId("drill-empty")).toBeVisible();
		await expect(page.getByTestId("stage")).toHaveCount(0);
		await setNumber(speed(page), 600);
		await page.getByTestId("drill-start").click();
		const passage = await shownPassage(page);
		const stage = page.getByTestId("stage");
		await expect(stage).toBeVisible();
		await expect(stage).toHaveAttribute("data-surface", "");
		await expect(page.getByTestId("word")).not.toBeEmpty();
		await expect(page.getByTestId("drill-question")).toHaveCount(0);
		await playThrough(page);
		await expect(stage).toHaveCount(0);
		await expect(page.getByTestId("drill-submit")).toBeDisabled();
		const total = await answer(page, "drill", passage, 3);

		await expect(page.getByTestId("drill-correct")).toHaveText(
			`3 of ${total} right`,
		);
		await expect(page.getByTestId("drill-comprehension")).toHaveText(
			String(Math.round((3 / total) * 100)),
		);
		await expect(page.getByTestId("drill-detail")).toContainText("900 WPM");
		await expect(page.getByTestId("drill-saved")).toBeVisible();
		await expect(page.getByTestId("drill-row")).toHaveCount(1);
		await expect(page.getByTestId("speed-point")).toHaveCount(1);
		const wpm = await page.getByTestId("drill-wpm").textContent();
		await expect(page.getByTestId("drill-row")).toContainText(wpm as string);

		const results = await stored(page);
		expect(results.map((each) => each.kind)).toEqual(["sprints"]);
		expect(results[0]?.scores.setWpm).toBe(600);
		expect(results[0]?.scores.sprintWpm).toBe(900);

		// A second run uses another passage.
		await page.getByTestId("drill-again").click();
		await page.getByTestId("drill-start").click();
		expect((await shownPassage(page)).id).not.toBe(passage.id);
		await page.getByTestId("drill-stop").click();

		await page.goto("/training");
		const latest = page.getByTestId("hub-sprints").getByTestId("hub-latest");
		await expect(latest).toContainText(`${wpm} WPM`);
	});

	test("pauses and resumes, and a stopped run saves nothing", async ({
		page,
	}) => {
		await open(page, "/training/sprints");
		await page.getByTestId("drill-start").click();
		await page.clock.runFor(2_000);
		const toggle = page.getByTestId("drill-pause");
		await expect(toggle).toBeFocused();
		await toggle.click();
		await expect(toggle).toHaveText("Play");
		const held = await page.getByTestId("word").textContent();
		await page.clock.runFor(120_000);
		await expect(phase(page)).toHaveAttribute("data-phase", "playing");
		await expect(page.getByTestId("word")).toHaveText(held as string);
		await toggle.click();
		await expect(toggle).toHaveText("Pause");
		await page.clock.runFor(2_000);
		await expect(page.getByTestId("word")).not.toHaveText(held as string);

		await page.getByTestId("drill-stop").click();
		await expect(phase(page)).toHaveAttribute("data-phase", "intro");
		await expect(page.getByTestId("stage")).toHaveCount(0);
		await expect(page.getByTestId("drill-start")).toBeFocused();
		await expect(page.getByTestId("drill-empty")).toBeVisible();
	});

	test("counts in first when the reader's countdown is on", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem("speeedy.reader", '{"countdown":true}'),
		);
		await open(page, "/training/sprints");
		await page.getByTestId("drill-start").click();
		await expect(page.getByTestId("countdown")).toHaveText("3");
		await page.clock.runFor(2_500);
		await expect(page.getByTestId("countdown")).toHaveCount(0);
		await expect(page.getByTestId("drill-pause")).toHaveText("Pause");
	});
});

test.describe("chunk-width practice", () => {
	test("shows several words a flash, keeps its settings and saves the warm-up with the result", async ({
		page,
	}) => {
		await open(page, "/training/chunk-width");
		await expect(width(page)).toHaveValue("2");
		await expect(ramp(page)).not.toBeChecked();
		await setNumber(speed(page), 600);
		await setNumber(width(page), 3);
		await ramp(page).check();

		await page.reload();
		await expect(phase(page)).toHaveAttribute("data-ready", "true");
		await expect(speed(page)).toHaveValue("600");
		await expect(width(page)).toHaveValue("3");
		await expect(ramp(page)).toBeChecked();

		await page.getByTestId("drill-start").click();
		const passage = await shownPassage(page);
		const first = passage.text.split(/\s+/).slice(0, 3).join(" ");
		await expect(page.getByTestId("word")).toHaveText(first);
		await playThrough(page);
		const total = await answer(page, "drill", passage, 99);
		await expect(page.getByTestId("drill-comprehension")).toHaveText("100");
		await expect(page.getByTestId("drill-detail")).toContainText(
			"3 words per flash",
		);
		await expect(page.getByTestId("drill-detail")).toContainText("warm-up");
		await expect(page.getByTestId("drill-saved")).toBeVisible();
		await expect(page.getByTestId("drill-row")).toHaveCount(1);
		await expect(page.getByTestId("drill-row").locator("td").nth(1)).toHaveText(
			"3",
		);
		const results = await stored(page);
		expect(results.map((each) => each.kind)).toEqual(["chunk-width"]);
		expect(results[0]?.scores).toMatchObject({
			chunkWidth: 3,
			ramp: 1,
			setWpm: 600,
			questions: total,
		});

		await page.goto("/training");
		const latest = page
			.getByTestId("hub-chunk-width")
			.getByTestId("hub-latest");
		await expect(latest).toContainText("3 words per flash");
		await expect(latest).toContainText("100% comprehension");
	});
});

test.describe("the Training pages", () => {
	for (const width of [390, 1440]) {
		test(`pass axe and fit at ${width}px in every step`, async ({ page }) => {
			test.setTimeout(150_000);
			await page.setViewportSize({ width, height: 900 });
			const check = async (label: string) => {
				await settled(page);
				const results = await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
					.analyze();
				expect(results.violations, label).toEqual([]);
				const overflow = await page.evaluate(
					() =>
						document.documentElement.scrollWidth -
						document.documentElement.clientWidth,
				);
				expect(overflow, `${label} overflows`).toBeLessThanOrEqual(0);
			};
			const shot = async (name: string) => {
				if (!process.env.SHOTS) return;
				await page.screenshot({
					path: `${process.env.SHOTS}/${name}-${width}.png`,
					fullPage: name !== "running",
				});
			};

			await open(page, "/training/chunk-width", { fake: false });
			await page.evaluate(() => document.fonts.ready);
			await check("intro");
			await setNumber(speed(page), 600);
			await page.getByTestId("drill-start").click();
			const passage = await shownPassage(page);
			await expect(page.getByTestId("word")).not.toBeEmpty();
			await page.waitForTimeout(1_500);
			await shot("running");
			// The header is dimmed while the words run, so axe looks at the run paused.
			await page.getByTestId("drill-pause").click();
			await check("paused");
			await page.getByTestId("drill-pause").click();
			await expect(phase(page)).toHaveAttribute("data-phase", "quiz", {
				timeout: 60_000,
			});
			await check("questions");
			await answer(page, "drill", passage, 99);
			await expect(page.getByTestId("drill-saved")).toBeVisible();
			await check("results");
			await shot("result");

			await page.reload();
			await expect(page.getByTestId("drill-row")).toHaveCount(1);
			await shot("drill");

			await page.goto("/training");
			await expect(
				page.getByTestId("hub-chunk-width").getByTestId("hub-latest"),
			).toContainText("WPM");
			await page.evaluate(() => document.fonts.ready);
			await check("hub");
			await shot("hub");
		});
	}
});

// Lessons 5 and 6 run in the real reader with Plus, on a text of at least 600 words.
const plusCourse = async (page: Page) =>
	page.route("**/api/plan", (route) => route.fulfill({ json: coursePlus }));
// 70 sentences of ten words: the right arrow moves a sentence, so each press is "s<n>w0".
const longText = Array.from({ length: 70 }, (_, s) =>
	Array.from({ length: 10 }, (_, w) => `s${s}w${w}${w === 9 ? "." : ""}`).join(
		" ",
	),
).join(" ");
const savedWpm = (page: Page) =>
	page.evaluate(
		() => JSON.parse(localStorage.getItem("speeedy.reader") ?? "{}").wpm,
	);
const zone = (page: Page, name: string) =>
	page
		.getByRole("group", { name: "Speed Zones" })
		.getByRole("button", { name, exact: true });

test("Lesson 5 with an empty Library uses a practice text and the reader's speed comes back", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await plusCourse(page);
	await page.goto("/training/course/5");
	await page.evaluate(() =>
		localStorage.setItem("speeedy.reader", JSON.stringify({ wpm: 300 })),
	);
	const main = page.locator("main");
	await expect(
		main.getByText(
			"No recent text in your Library is long enough, so this Lesson uses a practice text.",
		),
	).toBeVisible();
	await checkCourse(page, "lesson-5-built-in");
	await main.getByRole("button", { name: "Open in reader" }).click();
	const next = page.getByRole("button", { name: "Next", exact: true });
	const done = page.getByRole("button", { name: "Done", exact: true });
	await expect(page.getByText(/^Skim for about a minute/)).toBeVisible();
	await expect(page.getByTestId("url-hints-cue")).toHaveCount(0);
	await zone(page, "Skim").click();
	await expect(zone(page, "Skim")).toHaveAttribute("aria-pressed", "true");
	await expect(done).toHaveCount(0);
	// A reload, or a way out, finds the reader's own speed: the Lesson's was never saved.
	expect(await savedWpm(page)).toBe(300);
	expect(await rowsIn(page, "settings")).toEqual([]);
	await checkCourse(page, "lesson-5-reader-skim");
	await next.focus();
	await page.keyboard.press("Enter");
	await expect(page.getByText(/^Now read on properly/)).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Done", exact: true }),
	).toBeFocused();
	await zone(page, "Read").click();
	expect(await savedWpm(page)).toBe(300);
	await checkCourse(page, "lesson-5-reader-read");
	await page.getByRole("button", { name: "Done", exact: true }).click();
	await expect(page).toHaveURL(/\/training\/course\/5$/);
	await expect(main).toContainText(
		"You skimmed at 400 WPM and read at 250 WPM. Those speeds only lasted for that visit.",
	);
	expect(await stored(page)).toMatchObject([
		{ kind: "lesson", scores: { lesson: 5, skimWpm: 400, readWpm: 250 } },
	]);
	expect(Object.keys((await stored(page))[0]?.scores ?? {}).sort()).toEqual([
		"lesson",
		"readWpm",
		"skimWpm",
	]);
	expect(await rowsIn(page, "documents")).toEqual([]);
	expect(await savedWpm(page)).toBe(300);
	expect(await rowsIn(page, "settings")).toEqual([]);
	const keep = main.getByRole("button", { name: "Keep 250 WPM" });
	await expect(main).toContainText(
		"Your own speed is 300 WPM. Do you want to use 250 WPM instead?",
	);
	await checkCourse(page, "lesson-5-takeaway");
	await keep.press("Enter");
	await expect(
		main.getByText("Saved. Your speed is now 250 WPM."),
	).toBeVisible();
	expect(await savedWpm(page)).toBe(250);
	expect(await rowsIn(page, "settings")).toMatchObject([
		{ key: "wpm", value: 250 },
	]);
});

test("Lesson 5 on a Library text keeps its Position and the reader's own speed", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await plusCourse(page);
	await page.goto("/library");
	await page.getByRole("textbox", { name: "Text to read" }).fill(longText);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	const word = page.getByTestId("word");
	await expect(word).toHaveText("s0w0");
	await page.evaluate(() =>
		localStorage.setItem("speeedy.reader", JSON.stringify({ wpm: 300 })),
	);
	for (const key of ["ArrowRight", "ArrowRight", "ArrowRight"])
		await page.keyboard.press(key);
	await expect(word).toHaveText("s3w0");
	await page.goto("/training/course/5");
	const main = page.locator("main");
	await expect(
		main.getByRole("radio", { name: /\(\d+ words to read\)$/ }),
	).toBeChecked();
	await checkCourse(page, "lesson-5-own-text");
	await main.getByRole("button", { name: "Open in reader" }).click();
	await expect(word).toHaveText("s3w0");
	await expect(page.getByText(/^Skim for about a minute/)).toBeVisible();
	await zone(page, "Skim").click();
	await page.keyboard.press("ArrowRight");
	await expect(word).toHaveText("s4w0");
	expect(await savedWpm(page)).toBe(300);
	// A reload mid-Lesson finds the reader's own speed, and the text where it was left.
	await page.reload();
	await expect(word).toHaveText("s4w0");
	expect(await savedWpm(page)).toBe(300);
	expect(await rowsIn(page, "settings")).toEqual([]);
	await page.goto("/training/course/5");
	await main.getByRole("button", { name: "Open in reader" }).click();
	await expect(word).toHaveText("s4w0");
	await page.getByRole("button", { name: "Next", exact: true }).click();
	await page.getByRole("button", { name: "Back to Lesson" }).click();
	await expect(page).toHaveURL(/\/training\/course\/5$/);
	expect(await stored(page)).toEqual([]);
	expect(await savedWpm(page)).toBe(300);
	await main.getByRole("button", { name: "Open in reader" }).click();
	await expect(word).toHaveText("s4w0");
	// Read a little, so there is a Session to look at.
	await page.keyboard.press("Space");
	await expect(word).toHaveText(/^s[5-9]w/);
	await page.keyboard.press("Space");
	await page.getByRole("button", { name: "Next", exact: true }).click();
	const reached = await word.textContent();
	// Listen has no WPM setting, so the second part has no speed to report. The plan can't be
	// checked on the way back either, and the finished Lesson still shows what to remember.
	await page
		.getByRole("button", { name: "Listen", exact: true })
		.first()
		.click();
	await page.unroute("**/api/plan");
	await page.route("**/api/plan", (route) => route.abort());
	await page.getByRole("button", { name: "Done", exact: true }).click();
	await expect(page).toHaveURL(/\/training\/course\/5$/);
	await expect(main).toContainText(connect);
	await expect(main).toContainText(
		"Skimming and reading closely can suit different speeds.",
	);
	await expect(main.getByRole("button", { name: /^Keep/ })).toHaveCount(0);
	const results = await stored(page);
	expect(results).toHaveLength(1);
	expect(results[0]?.scores).toEqual({ lesson: 5, skimWpm: 300 });
	expect(JSON.stringify(results)).not.toMatch(/s0w0|documentId|title/);
	expect(await savedWpm(page)).toBe(300);
	expect(await rowsIn(page, "settings")).toEqual([]);
	// The text is the current document, read from its Position, as from the Library. Listen
	// shows no single word, so go back to the first mode.
	await page.evaluate(() => localStorage.removeItem("speeedy.reader.mode"));
	await page.goto("/reader");
	await expect(word).toHaveText(reached ?? "");
	await expect(
		page.getByRole("button", { name: "Done", exact: true }),
	).toHaveCount(0);
	const documents = await rowsIn<{ id: string }>(page, "documents");
	expect(documents).toHaveLength(1);
	const sessions = await rowsIn<{ documentId: string | null }>(
		page,
		"sessions",
	);
	expect(sessions.map((session) => session.documentId)).toEqual([
		documents[0]?.id,
	]);
});

test("Lesson 5 says when the Library can't be read, and looks again", async ({
	page,
}) => {
	await plusCourse(page);
	await page.addInitScript(() => {
		const { open } = IDBFactory.prototype;
		IDBFactory.prototype.open = function (...args) {
			if (!("libraryWorks" in window)) throw new Error("storage is off");
			return open.apply(this, args);
		};
	});
	await page.goto("/training/course/5");
	const main = page.locator("main");
	await expect(main.getByRole("alert")).toContainText(
		"Couldn’t open your Library, so this Lesson uses a practice text.",
	);
	await expect(
		main.getByRole("button", { name: "Open in reader" }),
	).toBeEnabled();
	await checkCourse(page, "lesson-5-unreadable");
	await page.evaluate(() => Object.assign(window, { libraryWorks: true }));
	await main.getByRole("button", { name: "Try again" }).click();
	await expect(
		main.getByText(/^No recent text in your Library is long enough/),
	).toBeVisible();
});

const stubVoices = (page: Page, voices: object[], appearAfterMs = 0) =>
	page.addInitScript(
		({ all, delay }) => {
			let loaded = delay === 0;
			const changed = new Set<() => void>();
			if (!loaded)
				setTimeout(() => {
					loaded = true;
					for (const listener of changed) listener();
				}, delay);
			Object.defineProperty(window, "speechSynthesis", {
				configurable: true,
				value: {
					speaking: false,
					pending: false,
					paused: false,
					getVoices: () => (loaded ? all : []),
					addEventListener: (type: string, listener: () => void) => {
						if (type === "voiceschanged") changed.add(listener);
					},
					removeEventListener: (type: string, listener: () => void) => {
						if (type === "voiceschanged") changed.delete(listener);
					},
					speak() {},
					cancel() {},
					pause() {},
					resume() {},
				},
			});
		},
		{ all: voices, delay: appearAfterMs },
	);

test("Lesson 6 with no voice opens in the Pacer and leaves the saved Reading Mode alone", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await plusCourse(page);
	await stubVoices(page, []);
	await page.goto("/training/course/6");
	const main = page.locator("main");
	await expect(
		main.getByText(
			"No voice on this device can read this text, so it opens in the Pacer.",
		),
	).toBeVisible();
	await checkCourse(page, "lesson-6-pacer");
	await main.getByRole("button", { name: "Open in reader" }).click();
	await expect(
		page.getByText("Follow the Pacer along the text", { exact: false }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Pacer", pressed: true }),
	).toBeVisible();
	await expect(page.getByTestId("url-hints-cue")).toHaveCount(0);
	expect(
		await page.evaluate(() => localStorage.getItem("speeedy.reader.mode")),
	).toBeNull();
	await checkCourse(page, "lesson-6-reader-pacer");
	await page.getByRole("button", { name: "Done", exact: true }).click();
	await expect(page).toHaveURL(/\/training\/course\/6$/);
	expect(await stored(page)).toMatchObject([{ scores: { lesson: 6 } }]);
	expect(Object.keys((await stored(page))[0]?.scores ?? {})).toEqual([
		"lesson",
	]);
	expect(
		await page.evaluate(() => localStorage.getItem("speeedy.reader.mode")),
	).toBeNull();
});

test("Lesson 6 opens in Listen when a voice for the text turns up", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await plusCourse(page);
	await stubVoices(
		page,
		[
			{
				voiceURI: "local-en-us",
				name: "Local English",
				lang: "en-US",
				localService: true,
				default: true,
			},
		],
		400,
	);
	await page.goto("/training/course/6");
	const main = page.locator("main");
	await expect(main.getByText(/^It opens in Listen/)).toBeVisible();
	await checkCourse(page, "lesson-6-listen");
	await main.getByRole("button", { name: "Open in reader" }).click();
	await expect(
		page.getByText(/^Follow the text while the voice reads it/),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Listen", pressed: true }),
	).toBeVisible();
	await expect(page.getByTestId("url-hints-cue")).toHaveCount(0);
	expect(
		await page.evaluate(() => localStorage.getItem("speeedy.reader.mode")),
	).toBeNull();
	await checkCourse(page, "lesson-6-reader-listen");
});
