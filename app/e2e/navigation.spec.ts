import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { chooseTheme } from "./theme.ts";

// Three chapters of three paragraphs of three sentences of three words. A word like `c2p3s1b`
// says where it is: chapter 2, paragraph 3, sentence 1, second word. A sentence ends on the
// word `c`. The chapter titles are single words, so a chapter starts on one Frame.
const TITLES = ["Alpha", "Beta", "Gamma"];

function makeBook(titles: readonly string[] = TITLES): string {
	return titles
		.map((title, c) => {
			const paragraphs = [1, 2, 3].map((p) =>
				[1, 2, 3]
					.map((s) => {
						const id = `c${c + 1}p${p}s${s}`;
						return `${id}a ${id}b ${id}c.`;
					})
					.join(" "),
			);
			return `# ${title}\n\n${paragraphs.join("\n\n")}`;
		})
		.join("\n\n");
}

const BOOK = makeBook();
const LAST_WORD = "c3p3s3c.";

const word = (page: Page) => page.getByTestId("word");
const progress = (page: Page) =>
	page.getByRole("slider", { name: "Reading progress" });
/** Opens a Markdown file in the reader, so its headings are chapters. It lands paused. */
async function openBook(page: Page, book: string = BOOK) {
	await page.goto("/reader");
	await page.getByLabel("Choose a file").setInputFiles({
		name: "book.md",
		mimeType: "text/markdown",
		buffer: Buffer.from(book),
	});
	await expect(word(page)).toHaveText(/\S/);
}

/** Takes the focus off every control, so keys go to the page. */
const focusPage = (page: Page) =>
	page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

/** Puts the reader on the last word, paused, with the focus on the page. */
async function goToEnd(page: Page) {
	await progress(page).focus();
	await page.keyboard.press("End");
	await expect(word(page)).toHaveText(LAST_WORD);
	await focusPage(page);
}

test.describe("rewind", () => {
	test("keys go back by sentence, paragraph and chapter", async ({ page }) => {
		await openBook(page);
		await goToEnd(page);

		// Sentence: to the start of this one, then the one before.
		await page.keyboard.press("ArrowLeft");
		await expect(word(page)).toHaveText("c3p3s3a");
		await page.keyboard.press("ArrowLeft");
		await expect(word(page)).toHaveText("c3p3s2a");

		// Paragraph: to the start of this one, then the one before.
		await page.keyboard.press("Shift+ArrowLeft");
		await expect(word(page)).toHaveText("c3p3s1a");
		await page.keyboard.press("Shift+ArrowLeft");
		await expect(word(page)).toHaveText("c3p2s1a");

		// Chapter: to the start of this one, then each one before, and no further than the first.
		await page.keyboard.press("c");
		await expect(word(page)).toHaveText("Gamma");
		await page.keyboard.press("c");
		await expect(word(page)).toHaveText("Beta");
		await page.keyboard.press("c");
		await expect(word(page)).toHaveText("Alpha");
		await page.keyboard.press("c");
		await expect(word(page)).toHaveText("Alpha");
	});

	test("buttons do the same", async ({ page }) => {
		await openBook(page);
		await goToEnd(page);
		const rewind = page.getByRole("group", { name: "Rewind" });
		await expect(rewind.getByRole("button")).toHaveText([
			/5 words/,
			/Sentence/,
			/Back one paragraph/,
			/Back one chapter/,
		]);

		await rewind.getByRole("button", { name: "Back one sentence" }).click();
		await expect(word(page)).toHaveText("c3p3s3a");
		await rewind.getByRole("button", { name: "Back one paragraph" }).click();
		await expect(word(page)).toHaveText("c3p3s1a");
		await rewind.getByRole("button", { name: "Back one paragraph" }).click();
		await expect(word(page)).toHaveText("c3p2s1a");
		await rewind.getByRole("button", { name: "Back one chapter" }).click();
		await expect(word(page)).toHaveText("Gamma");
		await rewind.getByRole("button", { name: "Back one chapter" }).click();
		await expect(word(page)).toHaveText("Beta");
	});

	test("are discoverable: named by the shortcut list and by the buttons' key hints", async ({
		page,
	}) => {
		await openBook(page);
		const rewind = page.getByRole("group", { name: "Rewind" });
		await expect(
			rewind.getByRole("button", { name: "Back one sentence" }),
		).toHaveAttribute("aria-keyshortcuts", "ArrowLeft");
		await expect(
			rewind.getByRole("button", { name: "Back one paragraph" }),
		).toHaveAttribute("aria-keyshortcuts", "Shift+ArrowLeft");
		await expect(
			rewind.getByRole("button", { name: "Back one chapter" }),
		).toHaveAttribute("aria-keyshortcuts", "C");

		await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
		const list = page.getByRole("list", { name: "Keyboard shortcuts" });
		await expect(list).toContainText("Back one sentence");
		await expect(list).toContainText("Back one paragraph");
		await expect(list).toContainText("Back one chapter");
	});

	test("a rewind while playing keeps playing", async ({ page }) => {
		await openBook(page);
		await page.getByRole("button", { name: "Chapters", exact: true }).click();
		await page.getByRole("button", { name: "Gamma", exact: true }).click();
		await page.getByRole("button", { name: "Play" }).click();
		await page.getByRole("button", { name: "Back one chapter" }).click();
		await expect(
			page.getByRole("button", { name: "Pause", exact: true }),
		).toBeVisible();
		await expect(word(page)).toHaveText(/^(Beta|c2|Gamma|c3)/);
		const here = (await word(page).textContent()) ?? "";
		await expect(word(page)).not.toHaveText(here, { timeout: 3000 });
		await expect(
			page.getByRole("button", { name: "Pause", exact: true }),
		).toBeVisible();
	});

	test("a text with no headings has no chapters to go back to", async ({
		page,
	}) => {
		await openBook(page, "one two three. four five six. seven eight nine.");
		await progress(page).focus();
		await page.keyboard.press("End");
		await expect(word(page)).toHaveText("nine.");
		await expect(
			page.getByRole("button", { name: "Back one chapter" }),
		).toBeDisabled();
		await expect(
			page.getByRole("button", { name: "Chapters", exact: true }),
		).toHaveCount(0);
		await focusPage(page);
		await page.keyboard.press("c");
		await expect(word(page)).toHaveText("nine.");
	});
});

test.describe("forward skip", () => {
	test("keys skip forward by sentence, paragraph and chapter and clamp at the end", async ({
		page,
	}) => {
		await openBook(page);
		await focusPage(page);

		// Start at Alpha (chapter 1 heading).
		await expect(word(page)).toHaveText("Alpha");
		await page.keyboard.press("ArrowRight");
		await expect(word(page)).toHaveText("c1p1s1a");
		await page.keyboard.press("ArrowRight");
		await expect(word(page)).toHaveText("c1p1s2a");

		// Paragraph: next block start.
		await page.keyboard.press("Shift+ArrowRight");
		await expect(word(page)).toHaveText("c1p2s1a");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(word(page)).toHaveText("c1p3s1a");

		// Chapter: next chapter, then last chapter, then clamp at the document end.
		await page.keyboard.press("]");
		await expect(word(page)).toHaveText("Beta");
		await page.keyboard.press("]");
		await expect(word(page)).toHaveText("Gamma");
		await page.keyboard.press("]");
		await expect(word(page)).toHaveText(LAST_WORD);
		await page.keyboard.press("]");
		await expect(word(page)).toHaveText(LAST_WORD);
	});

	test("buttons skip forward by paragraph and chapter with 2px-stroke icons and tooltips", async ({
		page,
	}) => {
		await openBook(page);
		const skip = page.getByRole("group", { name: "Skip forward" });
		const paraBtn = skip.getByRole("button", { name: "Forward one paragraph" });
		const chapBtn = skip.getByRole("button", { name: "Forward one chapter" });

		await expect(paraBtn).toHaveAttribute(
			"aria-keyshortcuts",
			"Shift+ArrowRight",
		);
		await expect(chapBtn).toHaveAttribute("aria-keyshortcuts", "]");
		await expect(paraBtn.locator("svg")).toHaveAttribute("stroke-width", "2");
		await expect(chapBtn.locator("svg")).toHaveAttribute("stroke-width", "2");

		await paraBtn.hover();
		await expect(paraBtn.getByTestId("tooltip")).toBeVisible();
		await expect(paraBtn.getByTestId("tooltip")).toHaveText(
			"Forward one paragraph",
		);

		await paraBtn.click();
		await expect(word(page)).toHaveText("c1p1s1a");
		await paraBtn.click();
		await expect(word(page)).toHaveText("c1p2s1a");

		await chapBtn.click();
		await expect(word(page)).toHaveText("Beta");
		await chapBtn.click();
		await expect(word(page)).toHaveText("Gamma");
		await chapBtn.click();
		await expect(word(page)).toHaveText(LAST_WORD);

		await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
		const list = page.getByRole("list", { name: "Keyboard shortcuts" });
		await expect(list).toContainText("Forward one sentence");
		await expect(list).toContainText("Forward one paragraph");
		await expect(list).toContainText("Forward one chapter");
	});

	test("a forward skip while playing keeps playing", async ({ page }) => {
		await openBook(page);
		await page.getByRole("button", { name: "Play" }).click();
		await page.getByRole("button", { name: "Forward one chapter" }).click();
		await expect(
			page.getByRole("button", { name: "Pause", exact: true }),
		).toBeVisible();
		await expect(word(page)).toHaveText(/^(Beta|c2)/);
	});

	test("a text with no headings disables forward chapter skip and ] stays put", async ({
		page,
	}) => {
		await openBook(page, "one two three. four five six. seven eight nine.");
		await expect(word(page)).toHaveText("one");
		await expect(
			page.getByRole("button", { name: "Forward one chapter" }),
		).toBeDisabled();
		await focusPage(page);
		await page.keyboard.press("]");
		await expect(word(page)).toHaveText("one");
	});

	test("forward paragraph and chapter skips advance Position within bounds at 390×844", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openBook(page);
		const bar = progress(page);
		const initialVal = Number(await bar.getAttribute("aria-valuenow"));
		expect(initialVal).toBe(0);

		await page.getByRole("button", { name: "Forward one paragraph" }).click();
		await expect(word(page)).toHaveText("c1p1s1a");
		const afterPara = Number(await bar.getAttribute("aria-valuenow"));
		expect(afterPara).toBeGreaterThan(initialVal);
		expect(afterPara).toBeLessThanOrEqual(100);

		await page.getByRole("button", { name: "Forward one chapter" }).click();
		await expect(word(page)).toHaveText("Beta");
		const afterChap = Number(await bar.getAttribute("aria-valuenow"));
		expect(afterChap).toBeGreaterThan(afterPara);
		expect(afterChap).toBeLessThanOrEqual(100);

		// Skipping past the last chapter clamps at the final word and end of the book.
		await page.getByRole("button", { name: "Forward one chapter" }).click();
		await page.getByRole("button", { name: "Forward one chapter" }).click();
		await expect(word(page)).toHaveText(LAST_WORD);
		await expect(page.getByTestId("word-count")).toHaveText("84 / 84 words");
		const atEnd = Number(await bar.getAttribute("aria-valuenow"));
		expect(atEnd).toBeGreaterThanOrEqual(afterChap);
		expect(atEnd).toBeLessThanOrEqual(100);

		const overflow = await page.evaluate(
			() =>
				document.documentElement.scrollWidth -
				document.documentElement.clientWidth,
		);
		expect(overflow).toBeLessThanOrEqual(0);
	});
});

test.describe("the progress bar", () => {
	test("is an ARIA slider that says how far, and where", async ({ page }) => {
		await openBook(page);
		const bar = progress(page);
		await expect(bar).toHaveAttribute("aria-valuemin", "0");
		await expect(bar).toHaveAttribute("aria-valuemax", "100");
		await bar.focus();
		await page.keyboard.press("End");
		await expect(bar).toHaveAttribute("aria-valuenow", "100");
		await expect(bar).toHaveAttribute("aria-valuetext", /100%.*Gamma/);
		await page.keyboard.press("Home");
		await expect(bar).toHaveAttribute("aria-valuenow", "0");
		await expect(bar).toHaveAttribute("aria-valuetext", /0%.*Alpha/);
	});

	test("seeks by keyboard: arrows 1%, Shift and Page keys 10%, Home and End", async ({
		page,
	}) => {
		await openBook(page);
		const bar = progress(page);
		await bar.focus();
		await page.keyboard.press("Home");
		await expect(word(page)).toHaveText("Alpha");
		await page.keyboard.press("ArrowRight");
		await expect(bar).toHaveAttribute("aria-valuenow", "1");
		await page.keyboard.press("ArrowUp");
		await expect(bar).toHaveAttribute("aria-valuenow", "2");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(bar).toHaveAttribute("aria-valuenow", "12");
		await page.keyboard.press("PageUp");
		await expect(bar).toHaveAttribute("aria-valuenow", "22");
		await expect(word(page)).toHaveText(/^c1p/);
		await page.keyboard.press("PageUp");
		await page.keyboard.press("PageUp");
		await expect(bar).toHaveAttribute("aria-valuenow", "42");
		await expect(word(page)).toHaveText(/^c2p/);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("PageDown");
		await expect(bar).toHaveAttribute("aria-valuenow", "31");
		await page.keyboard.press("End");
		await expect(bar).toHaveAttribute("aria-valuenow", "100");
		await expect(word(page)).toHaveText(LAST_WORD);
	});

	test("its arrows move the bar, not the sentence", async ({ page }) => {
		await openBook(page);
		await progress(page).focus();
		await page.keyboard.press("End");
		await page.keyboard.press("ArrowLeft");
		await expect(progress(page)).toHaveAttribute("aria-valuenow", "99");
		await expect(word(page)).not.toHaveText("c3p3s3a");
	});

	test("seeks by dragging, and a press on the bar jumps there", async ({
		page,
	}) => {
		await openBook(page);
		const bar = progress(page);
		await bar.scrollIntoViewIfNeeded();
		const box = (await bar.boundingBox()) as {
			x: number;
			y: number;
			width: number;
			height: number;
		};
		const y = box.y + box.height / 2;
		const at = (share: number) => box.x + box.width * share;

		await page.mouse.move(at(0.5), y);
		await page.mouse.down();
		await expect(bar).toHaveAttribute("aria-valuenow", /^(49|50|51)$/);
		await expect(word(page)).toHaveText(/^c2p/);

		await page.mouse.move(at(0.1), y, { steps: 6 });
		await expect(bar).toHaveAttribute("aria-valuenow", /^(9|10|11)$/);
		await expect(word(page)).toHaveText(/^c1p/);
		await page.mouse.up();

		// Letting go stays put, and a drag past either end stops at the end.
		await expect(word(page)).toHaveText(/^c1p/);
		await page.mouse.move(at(0.9), y);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width + 120, y, { steps: 4 });
		await page.mouse.up();
		await expect(bar).toHaveAttribute("aria-valuenow", "100");
		await expect(word(page)).toHaveText(LAST_WORD);
	});

	test("the fill follows the reading position, and the page does not scroll sideways", async ({
		page,
	}) => {
		await openBook(page);
		const fill = progress(page).locator(".fill");
		await progress(page).focus();
		await page.keyboard.press("Home");
		const start = (await fill.boundingBox()) as { width: number };
		await page.keyboard.press("End");
		await expect(word(page)).toHaveText(LAST_WORD);
		const end = (await fill.boundingBox()) as { width: number };
		expect(end.width).toBeGreaterThan(start.width + 100);
		const overflow = await page.evaluate(
			() =>
				document.documentElement.scrollWidth -
				document.documentElement.clientWidth,
		);
		expect(overflow).toBeLessThanOrEqual(0);
	});

	test("a seek is kept: a refresh resumes where the reader jumped to", async ({
		page,
	}) => {
		await openBook(page);
		await page.getByRole("button", { name: "Chapters", exact: true }).click();
		await page.getByRole("button", { name: "Beta", exact: true }).click();
		await expect(word(page)).toHaveText("Beta");
		await page.reload();
		await expect(word(page)).toHaveText("Beta");
	});
});

test.describe("the chapter list", () => {
	test("is a labelled list of the headings, behind a button", async ({
		page,
	}) => {
		await openBook(page);
		const toggle = page.getByRole("button", { name: "Chapters", exact: true });
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		const list = page.getByRole("list", { name: "Chapters" });
		await expect(list).toBeHidden();
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-expanded", "true");
		await expect(list).toBeVisible();
		await expect(list.getByRole("listitem")).toHaveCount(3);
		await expect(list.getByRole("button")).toHaveText(TITLES);
	});

	test("jumps to a chapter, and marks the chapter the reader is in", async ({
		page,
	}) => {
		await openBook(page);
		await page.getByRole("button", { name: "Chapters", exact: true }).click();
		const list = page.getByRole("list", { name: "Chapters" });
		await expect(list.getByRole("button", { name: "Alpha" })).toHaveAttribute(
			"aria-current",
			"true",
		);

		await list.getByRole("button", { name: "Beta" }).click();
		await expect(word(page)).toHaveText("Beta");
		await expect(list.getByRole("button", { name: "Beta" })).toHaveAttribute(
			"aria-current",
			"true",
		);
		await expect(
			list.getByRole("button", { name: "Alpha" }),
		).not.toHaveAttribute("aria-current", "true");
		await expect(progress(page)).toHaveAttribute("aria-valuetext", /Beta/);

		await list.getByRole("button", { name: "Gamma" }).click();
		await expect(word(page)).toHaveText("Gamma");
		// Back one chapter from the start of Gamma is Beta, and the list follows.
		await page.getByRole("button", { name: "Back one chapter" }).click();
		await expect(word(page)).toHaveText("Beta");
		await expect(list.getByRole("button", { name: "Beta" })).toHaveAttribute(
			"aria-current",
			"true",
		);
	});

	test("is keyboard operable", async ({ page }) => {
		await openBook(page);
		const toggle = page.getByRole("button", { name: "Chapters", exact: true });
		await toggle.focus();
		await page.keyboard.press("Enter");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(word(page)).toHaveText("Beta");
	});
});

test.describe("motion and dimming", () => {
	test("the seek bar does not animate with reduced motion", async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await openBook(page);
		const duration = await progress(page).evaluate(
			(bar) => getComputedStyle(bar).transitionDuration,
		);
		for (const part of duration.split(",")) {
			expect(Number.parseFloat(part)).toBeLessThan(0.001);
		}
	});

	test("the seek bar hides with the controls while reading", async ({
		page,
	}) => {
		await openBook(page);
		// Setting a file never touched the pointer, so the Play button still shows its
		// keyboard focus ring, and that keeps the controls lit. Take the focus off it first.
		await focusPage(page);
		await page.keyboard.press("k");
		await page.getByTestId("stage").hover();
		await expect(page.getByTestId("controls")).toHaveCSS("opacity", "0");
		await expect(progress(page)).toHaveCSS("opacity", "0");
		await expect(progress(page)).toBeAttached();
	});
});

for (const viewport of [
	{ name: "390px", width: 390, height: 844 },
	{ name: "desktop", width: 1280, height: 800 },
]) {
	test.describe(`axe on navigation at ${viewport.name}`, () => {
		test.beforeEach(async ({ page }) => {
			await page.setViewportSize(viewport);
		});

		const check = async (page: Page) => {
			await page.evaluate(() => document.fonts.ready);
			await settled(page);
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
			const overflow = await page.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			);
			expect(overflow).toBeLessThanOrEqual(0);
		};

		test("with the seek bar and the chapter list open", async ({ page }) => {
			await openBook(page);
			await page.getByRole("button", { name: "Chapters", exact: true }).click();
			await check(page);
		});

		test("in dark", async ({ page }) => {
			await openBook(page);
			await chooseTheme(page, { appearance: "Dark" });
			await page.getByRole("button", { name: "Chapters", exact: true }).click();
			await check(page);
		});
	});
}

test.describe("privacy", () => {
	const CANARIES = ["Zanzibarquokka", "Marmaladexylograph", "Pterodactylwhisk"];

	test("no word of the document reaches any request while the reader navigates", async ({
		page,
	}) => {
		const seen: { url: string; body: string; headers: string }[] = [];
		page.on("request", (request) => {
			seen.push({
				url: request.url(),
				body: request.postData() ?? "",
				headers: JSON.stringify(request.headers()),
			});
		});
		await page.route("**/api/e", (route) => route.fulfill({ status: 204 }));

		await openBook(page, makeBook(CANARIES));
		// Chapter list, key seeks, a drag, every rewind, and the chart.
		await page.getByRole("button", { name: "Chapters", exact: true }).click();
		await page
			.getByRole("list", { name: "Chapters" })
			.getByRole("button", { name: CANARIES[1] as string })
			.click();
		await progress(page).focus();
		await page.keyboard.press("PageUp");
		await page.keyboard.press("End");
		const box = (await progress(page).boundingBox()) as {
			x: number;
			y: number;
			width: number;
			height: number;
		};
		await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2, {
			steps: 5,
		});
		await page.mouse.up();
		await focusPage(page);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("Shift+ArrowLeft");
		await page.keyboard.press("c");
		await page.getByRole("button", { name: "Play" }).click();
		await page.waitForTimeout(1500);
		await page.getByRole("button", { name: "Pause", exact: true }).click();
		// Leave the reader, so any queued batch is sent, then give timers time to fire.
		await page.getByRole("link", { name: "Library" }).click();
		await expect(page).toHaveURL(/\/library$/);
		await page.waitForTimeout(2800);

		const events = seen.filter((request) => request.url.endsWith("/api/e"));
		expect(events.length).toBeGreaterThan(0);
		const everything = (request: (typeof seen)[number]) =>
			`${request.url}\n${request.body}\n${request.headers}`.toLowerCase();
		for (const canary of CANARIES) {
			for (const request of seen) {
				expect(everything(request)).not.toContain(canary.toLowerCase());
			}
		}
		for (const request of events) {
			expect(request.body).not.toMatch(/\bc\d+p\d+s\d+/);
		}
	});
});

test("holding the bar suspends playback until release", async ({ page }) => {
	await openBook(page);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Pause", exact: true }),
	).toBeVisible();
	const box = await progress(page).boundingBox();
	if (!box) throw Error("Missing slider");
	await page.mouse.move(box.x + box.width / 2, box.y + 2);
	await page.mouse.down();
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();
	const held = await word(page).textContent();
	await page.waitForTimeout(600);
	await expect(word(page)).toHaveText(held ?? "");
	await page.mouse.up();
	await expect(
		page.getByRole("button", { name: "Pause", exact: true }),
	).toBeVisible();
});
test("jump by percent or word and undo a reset", async ({ page }) => {
	await openBook(page);
	const open = page.getByRole("button", { name: "Go to", exact: true });
	await open.click();
	await page.getByRole("spinbutton", { name: "Percentage" }).fill("50");
	await page.getByRole("button", { name: "Jump", exact: true }).click();
	await expect(word(page)).toHaveText(/^c2p/);
	await open.click();
	await page
		.getByRole("combobox", { name: "Location type" })
		.selectOption("word");
	await page.getByRole("spinbutton", { name: "Word number" }).fill("29");
	await page.getByRole("button", { name: "Jump", exact: true }).click();
	await expect(word(page)).toHaveText("Beta");
	await open.click();
	await page.getByRole("button", { name: "Reset progress" }).click();
	await expect(word(page)).toHaveText("Alpha");
	await page.getByRole("button", { name: "Undo jump" }).click();
	await expect(word(page)).toHaveText("Beta");
});
