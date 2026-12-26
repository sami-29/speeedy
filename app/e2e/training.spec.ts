import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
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

test("the Course keeps a completed Benchmark and opens Lesson 2", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 320, height: 800 });
	async function check(name: string) {
		await settled(page);
		await page.evaluate(() => document.fonts.ready);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(320);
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
				await page.screenshot({
					path: `${process.env.SHOTS}/${name}-${colorScheme}-${width}.png`,
					fullPage: true,
				});
			}
		}
		await page.setViewportSize({ width: 320, height: 800 });
	}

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
