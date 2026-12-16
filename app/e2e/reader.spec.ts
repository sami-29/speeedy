import { readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { recordedWords, recordWords } from "./words.ts";

// Long enough that a slow runner cannot reach the end before a test pauses.
const TEXT =
	`one two three four five six seven eight nine ten eleven twelve ${"more ".repeat(60)}`.trim();
const WORDS = TEXT.split(" ");

const BOOK_FIXTURES = join(
	import.meta.dirname,
	"../../packages/parsers/test/fixtures",
);

/** Opens the text, which lands paused on its first word, and plays it. */
async function start(page: Page, text: string) {
	await open(page, text);
	await page.getByRole("button", { name: "Play", exact: true }).click();
}

async function open(page: Page, text: string) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

test.describe("paste to read", () => {
	test("paste, Start, read at 250 WPM, pause on a word", async ({ page }) => {
		await start(page, TEXT);
		const word = page.getByTestId("word");
		await expect(word).toHaveText(/\S/);
		await expect(page.getByTestId("wpm")).toHaveText("250 WPM");

		// Playwright polls, so wait for any later word rather than one exact word.
		await expect(word).toHaveText(/^(three|four|five|six|seven|eight)$/, {
			timeout: 4000,
		});
		await page.getByRole("button", { name: "Pause" }).click();
		const paused = (await word.textContent()) ?? "";
		expect(WORDS.indexOf(paused)).toBeGreaterThanOrEqual(2);

		// Paused means paused: the word holds still.
		await page.waitForTimeout(700);
		await expect(word).toHaveText(paused);

		await page.getByRole("button", { name: "Play" }).click();
		await expect(word).not.toHaveText(paused, { timeout: 2000 });
	});

	test("words arrive in order, none skipped, from the first", async ({
		page,
	}) => {
		await recordWords(page);
		await start(page, TEXT);
		await page.waitForTimeout(1000);
		const seen = await recordedWords(page);
		expect(seen.slice(0, 3)).toEqual(["one", "two", "three"]);
	});

	test("Space on the focused Play button plays and pauses", async ({
		page,
	}) => {
		await open(page, TEXT);
		await page.getByRole("button", { name: "Play", exact: true }).focus();
		await page.keyboard.press("Space");
		await expect(page.getByRole("button", { name: "Pause" })).toBeFocused();
		await page.keyboard.press("Space");
		await expect(
			page.getByRole("button", { name: "Play", exact: true }),
		).toBeFocused();
	});
});

test.describe("drop to read", () => {
	test("dropping a TXT opens it paused, and Play plays it", async ({
		page,
	}) => {
		await page.goto("/library");
		const data = await page.evaluateHandle(() => {
			const transfer = new DataTransfer();
			transfer.items.add(
				new File(["alpha beta gamma delta epsilon zeta"], "notes.txt", {
					type: "text/plain",
				}),
			);
			return transfer;
		});
		await page.getByTestId("intake-panel").dispatchEvent("drop", {
			dataTransfer: data,
		});
		await expect(page.getByTestId("word")).toHaveText("alpha");
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expect(page.getByTestId("word")).toHaveText("beta", {
			timeout: 3000,
		});
	});

	test("choosing a TXT with the file picker does the same", async ({
		page,
	}) => {
		await page.goto("/reader");
		await page.getByLabel("Choose a file").setInputFiles({
			name: "notes.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("alpha beta gamma delta"),
		});
		await expect(page.getByTestId("word")).toHaveText("alpha");
	});

	test("choosing an RTF with the file picker reads its words", async ({
		page,
	}) => {
		await page.goto("/reader");
		await page.getByLabel("Choose a file").setInputFiles({
			name: "letter.rtf",
			mimeType: "application/rtf",
			buffer: Buffer.from(
				"{\\rtf1\\ansi\\deff0 {\\fonttbl{\\f0 Arial;}}\\pard Caf\\'e9 {\\b bold} words stay.\\par}",
			),
		});
		await expect(page.getByTestId("word")).toHaveText("Café");
	});

	// The /epub-speed-reader page says MOBI, AZW3 and FB2 books open; these are the parsers'
	// fixtures, picked the way a reader picks them, with the MIME types browsers report.
	for (const [path, mimeType, first] of [
		["mobi/calibre.mobi", "application/x-mobipocket-ebook", "Bölüm"],
		["mobi/calibre.azw3", "", "Bölüm"],
		["fb2/lamp-keeper.fb2", "", "The"],
	] as const) {
		const name = path.split("/")[1] as string;
		test(`choosing a DRM-free ${name.split(".")[1]?.toUpperCase()} book reads its words`, async ({
			page,
		}) => {
			await page.goto("/reader");
			await page.getByLabel("Choose a file").setInputFiles({
				name,
				mimeType,
				buffer: readFileSync(join(BOOK_FIXTURES, path)),
			});
			await expect(page.getByTestId("word")).toHaveText(first);
		});
	}

	test("a Word file with scrambled text says so and leaves the paste box to use", async ({
		page,
	}) => {
		await page.goto("/reader");
		await page.getByLabel("Choose a file").setInputFiles({
			name: "broken.rtf",
			mimeType: "application/rtf",
			buffer: Buffer.from(`{\\rtf1\\ansi ${"\\u-3?".repeat(80)} words\\par}`),
		});
		const alert = page.getByRole("alert");
		await expect(alert).toContainText("looks scrambled");
		await expect(alert).toContainText("paste");
		const box = page.getByRole("textbox", { name: "Text to read" });
		await expect(box).toBeVisible();
		await box.fill("alpha beta gamma delta");
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page.getByTestId("word")).toHaveText("alpha");
	});
});

test.describe("the word", () => {
	for (const width of [390, 1440]) {
		test(`sits with its ORP letter on the centre line at ${width}px`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 844 });
			await open(page, "extraordinarily");
			const word = page.getByTestId("word");
			await expect(word).toHaveText("extraordinarily");
			const pivot = word.locator('[data-part="pivot"]');
			await expect(pivot).toHaveText(/^\S$/);
			await settled(page);
			const box = (await pivot.boundingBox()) as { x: number; width: number };
			expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThanOrEqual(
				2,
			);
		});
	}

	test("no rule runs down the page or through the stage", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await open(page, "extraordinarily");
		await expect(page.getByTestId("word")).toHaveText("extraordinarily");
		const rules = await page.evaluate(() => {
			const main = document.querySelector("main") as HTMLElement;
			const stage = document.querySelector('[data-testid="stage"]') as Element;
			const tall = stage.getBoundingClientRect().height * 0.9;
			return {
				page: getComputedStyle(main, "::before").content,
				stage: [...stage.querySelectorAll("*")].filter((el) => {
					const box = el.getBoundingClientRect();
					return box.width > 0 && box.width <= 4 && box.height >= tall;
				}).length,
			};
		});
		expect(rules).toEqual({ page: "none", stage: 0 });
	});

	test("cuts between words in Editorial: no fade, no slide", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem("speeedy.theme", "editorial"),
		);
		await start(page, TEXT);
		const word = page.getByTestId("word");
		await expect(word).toHaveText(/\S/);
		const motion = await word.evaluate((el) => {
			const out: { transition: string; animation: string; opacity: string }[] =
				[];
			for (
				let node: Element | null = el;
				node && node.tagName !== "BODY";
				node = node.parentElement
			) {
				const style = getComputedStyle(node);
				out.push({
					transition: style.transitionDuration,
					animation: style.animationName,
					opacity: style.opacity,
				});
			}
			return out;
		});
		for (const m of motion) {
			expect(m).toEqual({ transition: "0s", animation: "none", opacity: "1" });
		}
	});

	test("playing writes only the word element", async ({ page }) => {
		await start(page, TEXT);
		await expect(page.getByTestId("word")).toHaveText(/\S/);
		const result = await page.evaluate(
			() =>
				new Promise<{ outside: number; inside: number }>((resolve) => {
					const word = document.querySelector('[data-testid="word"]') as Node;
					// The seek bar is the one other thing that moves while reading: its fill is
					// written straight from the same frame events, too.
					const chart = document.querySelector(
						'[data-testid="seek-bar"]',
					) as Node;
					let outside = 0;
					let inside = 0;
					const observer = new MutationObserver((records) => {
						for (const record of records) {
							if (word.contains(record.target)) inside++;
							else if (!chart.contains(record.target)) outside++;
						}
					});
					observer.observe(document.querySelector("main") as Node, {
						subtree: true,
						childList: true,
						characterData: true,
						attributes: true,
					});
					setTimeout(() => {
						observer.disconnect();
						resolve({ outside, inside });
					}, 900);
				}),
		);
		expect(result.inside).toBeGreaterThan(0);
		expect(result.outside).toBe(0);
	});
});

test.describe("off the main thread", () => {
	test("parsing and the first Timeline run in workers", async ({ page }) => {
		let workers = 0;
		page.on("worker", () => workers++);
		await start(page, TEXT);
		await expect(page.getByTestId("word")).toHaveText(/\S/);
		expect(workers).toBeGreaterThanOrEqual(2);
	});
});

for (const viewport of [
	{ name: "390px", width: 390, height: 844 },
	{ name: "desktop", width: 1280, height: 800 },
]) {
	test(`axe passes on a paused reader at ${viewport.name}`, async ({
		page,
	}) => {
		await page.setViewportSize(viewport);
		await start(page, TEXT);
		await expect(page.getByTestId("word")).toHaveText(/\S/);
		await page.getByRole("button", { name: "Pause" }).click();
		await page.evaluate(() => document.fonts.ready);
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
	});
}
