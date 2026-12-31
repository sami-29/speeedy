import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { settings } from "./settings-panel.ts";
import { chooseTheme } from "./theme.ts";

// The centred reader: quiet while a word plays, the running text and the controls when paused.

// "s7a s7b s7c." The number is the sentence and the letter the place inside it.
const TEXT = Array.from(
	{ length: 150 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

const word = (page: Page) => page.getByTestId("word");
const controls = (page: Page) => page.getByTestId("controls");
const playButton = (page: Page) =>
	page.getByRole("button", { name: "Play", exact: true });
const pauseButton = (page: Page) =>
	page.getByRole("button", { name: "Pause", exact: true });
const seekBar = (page: Page) =>
	page.getByRole("slider", { name: "Reading progress" });

/** Paste a text and open it. It lands paused on its first word. */
/** Clicks the middle of `target`'s second letter, inside `within`'s text. */
async function clickWord(page: Page, within: Locator, target: string) {
	const at = await within
		.getByText(new RegExp(target))
		.first()
		.evaluate((node, find) => {
			const range = document.createRange();
			const textNode = [...node.childNodes].find(
				(child) =>
					child.nodeType === Node.TEXT_NODE &&
					(child.textContent ?? "").includes(find),
			) as Text;
			const offset = (textNode.textContent ?? "").indexOf(find);
			range.setStart(textNode, offset + 1);
			range.setEnd(textNode, offset + 2);
			const box = range.getBoundingClientRect();
			return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		}, target);
	await page.mouse.click(at.x, at.y);
}

async function open(page: Page, text = TEXT) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(word(page)).toHaveText(/\S/);
	// The reader arrives from the Library with the Theme's page entrance: boxes are measured
	// once it is at rest.
	await settled(page);
}

/** Play, and wait until a later word is on screen. */
async function play(page: Page) {
	const first = (await word(page).textContent()) ?? "";
	await playButton(page).click();
	await expect(word(page)).not.toHaveText(first, { timeout: 5000 });
}

/** Space pauses wherever the keyboard is. */
async function pause(page: Page) {
	await page.keyboard.press("k");
	await expect(playButton(page)).toBeVisible();
}

/** The page's box of an element, even while it is hidden. */
const rect = (target: Locator) =>
	target.evaluate((node) => {
		const box = node.getBoundingClientRect();
		return { x: box.x, y: box.y, width: box.width, height: box.height };
	});

async function pageScroll(page: Page) {
	return page.evaluate(() => ({
		down:
			document.documentElement.scrollHeight -
			document.documentElement.clientHeight,
		across:
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	}));
}

test.describe("the word", () => {
	test("two short red ticks sit above and below the pivot letter, clear of it", async ({
		page,
	}) => {
		await open(page, `extraordinary ${TEXT}`);
		await settled(page);
		const ticks = await word(page)
			.locator('[data-part="pivot"]')
			.evaluate((pivot) => {
				const box = pivot.getBoundingClientRect();
				const letter = getComputedStyle(pivot).color;
				const tick = (pseudo: "::before" | "::after") => {
					const style = getComputedStyle(pivot, pseudo);
					const top = box.top + Number.parseFloat(style.top);
					const height = Number.parseFloat(style.height);
					return {
						content: style.content,
						colour: style.backgroundColor,
						width: Number.parseFloat(style.width),
						top,
						bottom: top + height,
						height,
					};
				};
				return {
					letter,
					box: { top: box.top, bottom: box.bottom, height: box.height },
					above: tick("::before"),
					below: tick("::after"),
				};
			});
		for (const tick of [ticks.above, ticks.below]) {
			expect(tick.content).toBe('""');
			// The pivot's red.
			expect(tick.colour).toBe(ticks.letter);
			// Short: a stroke, not a rule.
			expect(tick.width).toBeLessThanOrEqual(3);
			expect(tick.height).toBeGreaterThan(0);
			expect(tick.height).toBeLessThan(ticks.box.height / 2);
		}
		expect(ticks.above.bottom).toBeLessThanOrEqual(ticks.box.top + 0.5);
		expect(ticks.below.top).toBeGreaterThanOrEqual(ticks.box.bottom - 0.5);
	});

	test("with peripheral context on, the words either side are faint", async ({
		page,
	}) => {
		await open(page);
		await play(page);
		await pause(page);
		const panel = await settings(page);
		await panel.getByRole("checkbox", { name: "Peripheral context" }).check();
		const before = page.getByTestId("peripheral-before");
		await expect(before).toHaveText(/\S/);
		const looks = await page.evaluate(() => {
			const read = (id: string) => {
				const node = document.querySelector(`[data-testid="${id}"]`);
				if (!node) throw new Error(`no ${id}`);
				const style = getComputedStyle(node);
				return {
					colour: style.color,
					size: Number.parseFloat(style.fontSize),
					opacity: Number(style.opacity),
				};
			};
			return { word: read("word"), near: read("peripheral-before") };
		});
		expect(looks.near.colour).not.toBe(looks.word.colour);
		expect(looks.near.size).toBeLessThan(looks.word.size);
	});

	// A long word is set smaller until it fits its side of the line, so its pivot letter stays
	// on the centre line and no letter is cut off, in every Theme's face.
	for (const theme of ["speeedy", "editorial", "cozy"]) {
		for (const long of ["extraordinarily", "internationalization."]) {
			test(`"${long}" keeps its pivot on the centre line and stays whole at 390px in ${theme}`, async ({
				page,
			}) => {
				await page.addInitScript(
					(id) => localStorage.setItem("speeedy.theme", id),
					theme,
				);
				await page.setViewportSize({ width: 390, height: 844 });
				await open(page, `${long} ${TEXT}`);
				await expect(word(page)).toHaveText(long);
				await page.evaluate(() => document.fonts.ready);
				await settled(page);
				const seen = await word(page).evaluate((node) => {
					const pivot = node.querySelector('[data-part="pivot"]') as Element;
					const box = pivot.getBoundingClientRect();
					const range = document.createRange();
					range.selectNodeContents(node);
					const ink = range.getBoundingClientRect();
					return {
						centre: box.x + box.width / 2,
						left: ink.left,
						right: ink.right,
					};
				});
				expect(Math.abs(seen.centre - 195), long).toBeLessThanOrEqual(2);
				expect(seen.left, long).toBeGreaterThanOrEqual(0);
				expect(seen.right, long).toBeLessThanOrEqual(390);
			});
		}
	}
});

test.describe("opening a document", () => {
	test("lands paused, and Play starts it", async ({ page }) => {
		await open(page);
		await expect(playButton(page)).toBeVisible();
		const first = await word(page).textContent();
		await page.waitForTimeout(800);
		await expect(word(page)).toHaveText(first ?? "");
		await playButton(page).click();
		await expect(word(page)).not.toHaveText(first ?? "", { timeout: 5000 });
	});

	test("Space starts it", async ({ page }) => {
		await open(page);
		const first = await word(page).textContent();
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		await page.keyboard.press(" ");
		await expect(word(page)).not.toHaveText(first ?? "", { timeout: 5000 });
	});

	test("a tap on the reading area starts it, and another pauses it", async ({
		page,
	}) => {
		await open(page);
		const first = await word(page).textContent();
		await word(page).click();
		await expect(word(page)).not.toHaveText(first ?? "", { timeout: 5000 });
		await page.getByTestId("stage").click();
		await expect(playButton(page)).toBeVisible();
	});

	test("with the start countdown on, Play counts in first", async ({
		page,
	}) => {
		await open(page);
		const panel = await settings(page);
		await panel.getByRole("checkbox", { name: "Start countdown" }).check();
		await page.keyboard.press("Escape");
		await playButton(page).click();
		await expect(page.getByTestId("countdown")).toBeVisible();
		await expect(page.getByTestId("countdown")).toBeHidden({ timeout: 6000 });
		await expect(pauseButton(page)).toBeAttached();
	});
});

for (const viewport of [
	{ name: "desktop", width: 1440, height: 900 },
	{ name: "phone", width: 390, height: 844 },
]) {
	test.describe(`playing and paused on ${viewport.name}`, () => {
		test.use({ viewport: { width: viewport.width, height: viewport.height } });

		test("playing hides every control but the word; pausing shows them, and the bottom bar never moves", async ({
			page,
		}) => {
			await open(page);
			const chrome = [
				controls(page),
				page.getByTestId("reader-bar"),
				page.getByTestId("reader-strip"),
				page.getByTestId("seek-bar"),
			];
			// A phone's reader has no site header.
			if (viewport.width > 860) chrome.push(page.locator("header").first());
			for (const part of chrome) await expect(part).toBeVisible();
			const paused = await rect(controls(page));

			await play(page);
			await word(page).hover();
			for (const part of chrome) {
				await expect(part).toHaveCSS("opacity", "0");
			}
			await expect(word(page)).toBeVisible();
			expect(await rect(controls(page))).toEqual(paused);

			await pause(page);
			for (const part of chrome) {
				await expect(part).toHaveCSS("opacity", "1");
			}
			expect(await rect(controls(page))).toEqual(paused);
		});
	});
}

test.describe("paused", () => {
	test("the word area shows the running text as a centred column, and a tap on a word goes to its sentence", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await open(page);
		await play(page);
		await pause(page);
		const text = page.getByTestId("paused-text");
		await expect(text).toBeVisible();
		await expect(word(page)).toBeHidden();
		const column = await rect(text.locator(".text"));
		expect(Math.abs(column.x + column.width / 2 - 720)).toBeLessThanOrEqual(2);
		expect(column.width).toBeLessThan(900);

		// A word further on, by its own text: RSVP goes to the start of its sentence.
		await clickWord(page, text, "s9b");
		await expect(text.locator('[data-state="now"]')).toHaveText("s9a");
		// It stays paused, and Play reads on from there.
		await expect(playButton(page)).toBeVisible();
		await playButton(page).click();
		await expect(word(page)).toHaveText(/^s(9[abc]|1\d)/, { timeout: 5000 });
	});

	test("in Pacer, a tap on a word goes there too", async ({ page }) => {
		await open(page);
		await page
			.getByRole("group", { name: "Reading Mode" })
			.getByRole("button", { name: "Pacer" })
			.click();
		const text = page.getByTestId("pacer");
		await expect(text).toBeVisible();
		await clickWord(page, text, "s9b");
		await expect(text.locator('[data-state="now"]')).toHaveText("s9b");
		await expect(playButton(page)).toBeVisible();
	});

	test("a strip above the running text holds the Reading Mode switch and Chapters", async ({
		page,
	}) => {
		await page.goto("/reader");
		// A Markdown file's headings are its chapters.
		await page.getByLabel("Choose a file").setInputFiles({
			name: "book.md",
			mimeType: "text/markdown",
			buffer: Buffer.from(
				`# One\n\n${TEXT.slice(0, 400)}\n\n# Two\n\n${TEXT.slice(400)}`,
			),
		});
		await expect(word(page)).toHaveText(/\S/);
		await play(page);
		await pause(page);
		const strip = page.getByTestId("reader-strip");
		await expect(
			strip.getByRole("group", { name: "Reading Mode" }),
		).toBeVisible();
		await expect(
			strip.getByRole("button", { name: "Chapters", exact: true }),
		).toBeVisible();
		const above = await rect(strip);
		const below = await rect(page.getByTestId("paused-text"));
		expect(above.y + above.height).toBeLessThanOrEqual(below.y + 0.5);
	});

	test("the seek bar is 4px at rest and 10px with a thumb on hover; it shows progress and seeks", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await open(page);
		const bar = page.getByTestId("seek-bar");
		const stage = await rect(page.getByTestId("stage"));
		const atRest = await rect(bar);
		expect(atRest.height).toBe(4);
		expect(atRest.y).toBeLessThan(stage.y);
		expect(atRest.width).toBeGreaterThan(1300);
		await expect(bar.getByTestId("seek-thumb")).toBeHidden();

		await bar.hover();
		await expect.poll(async () => (await rect(bar)).height).toBe(10);
		await expect(bar.getByTestId("seek-thumb")).toBeVisible();

		const box = await rect(bar);
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect
			.poll(async () =>
				Number(await seekBar(page).getAttribute("aria-valuenow")),
			)
			.toBeGreaterThanOrEqual(48);
		expect(
			Number(await seekBar(page).getAttribute("aria-valuenow")),
		).toBeLessThanOrEqual(52);
		// Half the text's characters: sentences 1 to 9 are shorter than the rest, and 100
		// on longer, so the middle falls around sentence 81.
		await expect(word(page)).toHaveText(/^s(79|8[0-3])[abc]/);

		await seekBar(page).focus();
		await page.keyboard.press("Home");
		await expect(seekBar(page)).toHaveAttribute("aria-valuenow", "0");
		await expect.poll(async () => (await rect(bar)).height).toBe(10);
	});

	test("time left and the word count show while paused, not while playing", async ({
		page,
	}) => {
		await open(page);
		const left = page.getByTestId("time-left");
		const count = page.getByTestId("word-count");
		await expect(left).toBeVisible();
		await expect(left).toHaveText(/\d+\s*min left|\d+\s*s left/);
		await expect(count).toHaveText(/1 \/ 450 words/);
		await play(page);
		await word(page).hover();
		await expect(left).toBeHidden();
		await expect(count).toBeHidden();
		await pause(page);
		await expect(left).toBeVisible();
		await expect(count).toHaveText(/^\d+ \/ 450 words$/);
	});

	test("the WPM control sits in the bottom bar with Speed Zones beside it while paused; no WPM numeral or speed chart", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await open(page);
		const bar = controls(page);
		await expect(
			bar.getByRole("slider", { name: "Reading speed" }),
		).toBeVisible();
		await expect(bar.getByRole("button", { name: "Faster" })).toBeVisible();
		const zones = bar.getByRole("group", { name: "Speed Zones" });
		await expect(zones).toBeVisible();
		await expect(page.getByTestId("progress-chart")).toHaveCount(0);
		// Nothing on the reading screen but the word is set larger than the controls' type.
		const sizes = await page.evaluate(() =>
			[...document.querySelectorAll("main *")]
				.filter((node) => !node.closest('[data-testid="stage"]'))
				.filter((node) => (node as HTMLElement).getClientRects().length > 0)
				.map((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
		);
		expect(Math.max(...sizes)).toBeLessThanOrEqual(24);

		await play(page);
		await bar.hover();
		await expect(zones).toBeHidden();
		await pause(page);
		await expect(zones).toBeVisible();
	});
});

test.describe("the pause view setting", () => {
	test("The word keeps the word on screen while paused", async ({ page }) => {
		await open(page);
		await play(page);
		await pause(page);
		await expect(page.getByTestId("paused-text")).toBeVisible();
		const panel = await settings(page);
		await panel.getByRole("radio", { name: "The word" }).check();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("paused-text")).toHaveCount(0);
		await expect(word(page)).toBeVisible();
	});
});

for (const width of [320, 390]) {
	test(`at ${width}px the reader fits with no page scroll, playing and paused`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 568 });
		await open(page);
		expect(await pageScroll(page)).toEqual({ down: 0, across: 0 });
		await expect(word(page)).toBeInViewport({ ratio: 1 });
		await expect(playButton(page)).toBeInViewport({ ratio: 1 });
		await play(page);
		expect(await pageScroll(page)).toEqual({ down: 0, across: 0 });
		await pause(page);
		expect(await pageScroll(page)).toEqual({ down: 0, across: 0 });
		await expect(page.getByTestId("paused-text")).toBeInViewport();
		await expect(playButton(page)).toBeInViewport({ ratio: 1 });
	});
}

for (const appearance of ["Light", "Dark"] as const) {
	for (const width of [320, 1440]) {
		test(`axe passes on the paused reader at ${width}px in ${appearance.toLowerCase()}`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: width < 800 ? 640 : 900 });
			await open(page);
			await chooseTheme(page, { appearance });
			await play(page);
			await pause(page);
			await settled(page);
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
			expect(await pageScroll(page)).toEqual({ down: 0, across: 0 });
		});
	}
}
