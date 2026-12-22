import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { chooseTheme } from "./theme.ts";

// 150 sentences of three words: "s7a s7b s7c." The number is the sentence and the letter
// the place inside it, so a word's place in the text is easy to read back.
const SENTENCES = Array.from(
	{ length: 150 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

const word = (page: Page) => page.getByTestId("word");
const ticker = (page: Page) => page.getByTestId("ticker");
const now = (page: Page) => ticker(page).locator('[data-state="now"]');
const nowText = async (page: Page) =>
	(await now(page).allTextContents()).join("");
const modeButton = (page: Page, name: string) =>
	page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name, exact: true });
const playButton = (page: Page) => page.getByRole("button", { name: "Play" });
const pauseButton = (page: Page) =>
	page.getByRole("button", { name: "Pause", exact: true });
const blur = (page: Page) =>
	page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

async function startPaused(page: Page, text: string = SENTENCES) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(word(page)).toHaveText(/\S/);
	await expect(playButton(page)).toBeVisible();
}

async function openTicker(page: Page, text: string = SENTENCES) {
	await startPaused(page, text);
	await modeButton(page, "Ticker").click();
	await expect(now(page)).toBeVisible();
}

/**
 * Where the current word is against the reading line: how far its start is left of the
 * line, and how wide it is with the gap after it. Both from one look at the page.
 */
const underLine = (page: Page) =>
	ticker(page).evaluate((stage) => {
		const current = stage.querySelector('[data-state="now"]');
		const band = stage.querySelector('[data-testid="ticker-band"]');
		if (!current || !band) return undefined;
		const line =
			band.getBoundingClientRect().left + band.clientWidth * 0.35 + 1.5;
		const box = current.getBoundingClientRect();
		const next = current.nextElementSibling?.getBoundingClientRect();
		return {
			text: current.textContent,
			passed: line - box.left,
			reach: (next ? next.left : box.right + box.height) - box.left,
		};
	});

/** The left edge of the word "s1a", which moves with the strip. */
const stripAt = (page: Page) =>
	ticker(page)
		.locator('[data-testid="ticker-strip"] span')
		.first()
		.evaluate((el) => el.getBoundingClientRect().left);

test.describe("Ticker", () => {
	test("is a Reading Mode: one line of the text, the current word on the reading line", async ({
		page,
	}) => {
		await openTicker(page);
		await expect(modeButton(page, "Ticker")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect(word(page)).toHaveCount(0);
		const at = await underLine(page);
		expect(at?.text).toMatch(/^s1a/);
		expect(at?.passed).toBeCloseTo(0, 0);
		// The words sit on one line.
		const tops = await ticker(page)
			.locator('[data-testid="ticker-strip"] span')
			.evaluateAll((spans) => [
				...new Set(
					spans.map((el) => Math.round(el.getBoundingClientRect().top)),
				),
			]);
		expect(tops).toHaveLength(1);
	});

	test("switching with the other modes never moves the Position", async ({
		page,
	}) => {
		await page.goto("/reader");
		await page.getByRole("textbox", { name: "Text to read" }).fill(SENTENCES);
		await page.getByRole("button", { name: "Start" }).click();
		await playButton(page).click();
		await expect(word(page)).toHaveText(/^s[3-9]/, { timeout: 12_000 });
		await pauseButton(page).click();
		const held = (await word(page).textContent()) ?? "";

		await modeButton(page, "Ticker").click();
		await expect(now(page)).toHaveText(held);
		// Paused stays paused through the switch.
		await expect(playButton(page)).toBeVisible();
		await modeButton(page, "Pacer").click();
		await expect(
			page.getByTestId("pacer").locator('[data-state="now"]'),
		).toHaveText(held);
		await modeButton(page, "Ticker").click();
		await expect(now(page)).toHaveText(held);
		await modeButton(page, "Listen").click();
		await expect(
			page.getByTestId("listen").locator('[data-state="now"]').first(),
		).toBeVisible();
		await modeButton(page, "Ticker").click();
		await expect(now(page)).toHaveText(held);
		await modeButton(page, "RSVP").click();
		await expect(word(page)).toHaveText(held);
	});

	test("a rewind in Ticker is the Position RSVP picks up", async ({ page }) => {
		await page.goto("/reader");
		await page.getByRole("textbox", { name: "Text to read" }).fill(SENTENCES);
		await page.getByRole("button", { name: "Start" }).click();
		await playButton(page).click();
		await expect(word(page)).toHaveText(/^s[3-9]/, { timeout: 12_000 });
		await pauseButton(page).click();
		await modeButton(page, "Ticker").click();
		await blur(page);
		await page.keyboard.press("ArrowLeft");
		await expect(now(page)).toHaveText(/^s\d+a$/);
		const back = await nowText(page);
		await expect
			.poll(async () => (await underLine(page))?.passed)
			.toBeCloseTo(0, 0);
		await modeButton(page, "RSVP").click();
		await expect(word(page)).toHaveText(back);
	});

	test("scrolls while playing, with the current word under the reading line, and stops on Pause", async ({
		page,
	}) => {
		await openTicker(page);
		const from = await stripAt(page);
		await playButton(page).click();
		const samples: NonNullable<Awaited<ReturnType<typeof underLine>>>[] = [];
		for (let i = 0; i < 25; i++) {
			const sample = await underLine(page);
			if (sample) samples.push(sample);
			await page.waitForTimeout(40);
		}
		await pauseButton(page).click();
		expect(new Set(samples.map((s) => s.text)).size).toBeGreaterThan(2);
		for (const s of samples) {
			expect(s.passed, `${s.text} reached ${s.passed}`).toBeGreaterThanOrEqual(
				-1,
			);
			expect(s.passed, `${s.text} reached ${s.passed}`).toBeLessThanOrEqual(
				s.reach + 1,
			);
		}
		// It steps from word to word, so each word lands at its start under the line.
		for (const s of samples) {
			expect(s.passed, `${s.text} reached ${s.passed}`).toBeLessThanOrEqual(1);
		}
		const stopped = await stripAt(page);
		expect(stopped).toBeLessThan(from);
		await page.waitForTimeout(300);
		expect(await stripAt(page)).toBe(stopped);
		expect((await underLine(page))?.passed).toBeCloseTo(0, 0);
	});

	test("a reader who was playing keeps playing after the switch", async ({
		page,
	}) => {
		await page.goto("/reader");
		await page.getByRole("textbox", { name: "Text to read" }).fill(SENTENCES);
		await page.getByRole("button", { name: "Start" }).click();
		await expect(word(page)).toHaveText(/\S/);
		await playButton(page).click();
		await modeButton(page, "Ticker").click();
		await expect(pauseButton(page)).toBeVisible();
		const first = await nowText(page);
		await expect.poll(() => nowText(page)).not.toBe(first);
	});

	test("read words turn faint, and vermilion marks the current word alone", async ({
		page,
	}) => {
		await openTicker(page);
		await blur(page);
		await playButton(page).click();
		await expect(now(page)).toHaveText(/^s[2-9]/, { timeout: 12_000 });
		await pauseButton(page).click();
		const strip = ticker(page).getByTestId("ticker-strip");
		const colour = (state: string) =>
			strip
				.locator(`[data-state="${state}"]`)
				.first()
				.evaluate((el) => getComputedStyle(el).color);
		expect(await colour("read")).not.toBe(await colour("ahead"));
		expect(await colour("now")).toBe(await colour("ahead"));
		await expect(now(page)).not.toHaveCSS("box-shadow", "none");
		await expect(strip.locator('[data-state="ahead"]').first()).toHaveCSS(
			"box-shadow",
			"none",
		);
	});

	test("a very long paragraph keeps only a stretch of it on the page", async ({
		page,
	}) => {
		const long = Array.from({ length: 20_000 }, (_, i) => `w${i}`).join(" ");
		await openTicker(page, long);
		const count = await ticker(page)
			.locator('[data-testid="ticker-strip"] span')
			.count();
		expect(count).toBeGreaterThan(5);
		expect(count).toBeLessThan(400);
	});

	test("runs a Hebrew text from right to left", async ({ page }) => {
		await openTicker(page, "שלום לכם חברים יקרים מאוד");
		const lefts = await ticker(page)
			.locator('[data-testid="ticker-strip"] span')
			.evaluateAll((spans) =>
				spans.map((el) => el.getBoundingClientRect().left),
			);
		expect(lefts[1]).toBeLessThan(lefts[0] as number);
		expect(lefts[2]).toBeLessThan(lefts[1] as number);
	});

	test("steps from word to word when motion is reduced", async ({ page }) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await openTicker(page);
		await playButton(page).click();
		const passed: number[] = [];
		for (let i = 0; i < 20; i++) {
			const sample = await underLine(page);
			if (sample) passed.push(sample.passed);
			await page.waitForTimeout(40);
		}
		for (const value of passed) expect(Math.abs(value)).toBeLessThanOrEqual(1);
	});

	for (const theme of [
		"Speeedy",
		"Editorial (experimental)",
		"Cozy",
	] as const) {
		for (const appearance of ["Light", "Dark"] as const) {
			test(`is drawn from ${theme} ${appearance.toLowerCase()}`, async ({
				page,
			}) => {
				await openTicker(page);
				// Picked with the Ticker open: the line is laid out again in the theme's face.
				await chooseTheme(page, { theme, appearance });
				await page.evaluate(() => document.fonts.ready);
				const tokens = await page.evaluate(() => {
					const probe = document.createElement("span");
					document.body.append(probe);
					const colour = (name: string) => {
						probe.style.color = `var(${name})`;
						return getComputedStyle(probe).color;
					};
					const result = {
						ink: colour("--color-ink"),
						red: colour("--color-red"),
						paper: colour("--color-paper"),
					};
					probe.remove();
					return result;
				});
				await expect(now(page)).toHaveCSS("color", tokens.ink);
				expect(
					await now(page).evaluate((el) => getComputedStyle(el).boxShadow),
				).toContain(tokens.red);
				await expect(ticker(page).getByTestId("ticker-band")).toHaveCSS(
					"background-color",
					tokens.paper,
				);
				// No word runs into the next one, whatever the face.
				await expect
					.poll(() =>
						ticker(page)
							.locator('[data-testid="ticker-strip"] span')
							.evaluateAll((spans) => {
								const boxes = spans
									.map((el) => el.getBoundingClientRect())
									.sort((a, b) => a.left - b.left);
								return boxes.filter(
									(box, i) => i > 0 && box.left < (boxes[i - 1]?.right ?? 0),
								).length;
							}),
					)
					.toBe(0);
				await expect
					.poll(async () => (await underLine(page))?.passed)
					.toBeCloseTo(0, 0);
				await page.keyboard.press("f");
				await expect(page.locator("html")).toHaveAttribute("data-focus", "on");
				await expect(ticker(page)).toBeInViewport({ ratio: 1 });
				await expect(now(page)).toBeInViewport();
				const results = await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
					.analyze();
				expect(results.violations).toEqual([]);
			});
		}
	}

	for (const width of [320, 390, 1440]) {
		test(`fits ${width}px without a page scroll, in and out of focus`, async ({
			page,
		}) => {
			await page.setViewportSize({
				width,
				height: width < 800 ? 640 : 900,
			});
			await openTicker(page);
			const scroll = () =>
				page.evaluate(() => ({
					down:
						document.documentElement.scrollHeight -
						document.documentElement.clientHeight,
					across:
						document.documentElement.scrollWidth -
						document.documentElement.clientWidth,
				}));
			expect(await scroll()).toEqual({ down: 0, across: 0 });
			await expect(modeButton(page, "Listen")).toBeInViewport({ ratio: 1 });
			await page.keyboard.press("f");
			await expect(page.locator("html")).toHaveAttribute("data-focus", "on");
			expect(await scroll()).toEqual({ down: 0, across: 0 });
			await expect(ticker(page)).toBeInViewport({ ratio: 1 });
			// Resizing in focus lays the line out again, with the word still on its line.
			await page.setViewportSize({ width: 700, height: 500 });
			await expect
				.poll(async () => (await underLine(page))?.passed)
				.toBeCloseTo(0, 0);
		});
	}
});
