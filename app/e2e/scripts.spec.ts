import { expect, type Page, test } from "@playwright/test";

// Ticket 110: 1.x claimed "Arabic & CJK". This reads a short Arabic and a short Chinese and
// Japanese text from the Library, to see that each one opens, plays and is split into words.
// It checks what the reader does with the text, not how the letters are drawn: see the
// ticket for what was seen on screen.

// Arabic separates words with spaces. Long enough that a slow runner cannot reach the end.
const ARABIC =
	"القراءة مهارة يتعلمها الإنسان مع الوقت. يقرأ الناس الكتب والمقالات كل يوم، ويتحسن فهمهم بالممارسة. ".repeat(
		6,
	);
// Chinese and Japanese have no spaces between words.
const CHINESE =
	"我们每天都在阅读很多文字。阅读是一种可以慢慢练习的技能。".repeat(6);
const JAPANESE =
	"私たちは毎日たくさんの文章を読んでいます。読書は少しずつ練習できる技術です。".repeat(
		6,
	);

/** Records every word the reader shows, from before the page loads. */
async function recordWords(page: Page) {
	await page.addInitScript(() => {
		const seen: string[] = [];
		(window as unknown as { __words: string[] }).__words = seen;
		new MutationObserver(() => {
			const text =
				document.querySelector('[data-testid="word"]')?.textContent ?? "";
			if (text && text !== seen[seen.length - 1]) seen.push(text);
		}).observe(document, {
			subtree: true,
			childList: true,
			characterData: true,
		});
	});
}

/** Pastes `text` into the Library, opens it and plays it for a moment. */
async function read(page: Page, text: string): Promise<string[]> {
	await page.goto("/library");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page).toHaveURL(/\/reader$/);
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByRole("button", { name: "Pause" }).click();
	return page.evaluate(
		() => (window as unknown as { __words: string[] }).__words,
	);
}

const SAMPLES = [
	{ name: "Arabic", text: ARABIC },
	{ name: "Chinese", text: CHINESE },
	{ name: "Japanese", text: JAPANESE },
] as const;

for (const sample of SAMPLES) {
	test(`reads a short ${sample.name} text from the Library without errors`, async ({
		page,
	}) => {
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await recordWords(page);

		const words = await read(page, sample.text);

		expect(errors).toEqual([]);
		// Several words went by, each a piece of the text and none the whole sentence.
		expect(words.length).toBeGreaterThanOrEqual(4);
		for (const word of words) {
			expect(sample.text).toContain(word.replace(/\s+/g, ""));
			expect(Array.from(word).length).toBeLessThan(12);
		}
		// In the order of the text: each word is found after the one before it.
		let at = 0;
		for (const word of words) {
			const next = sample.text.indexOf(word, at);
			expect(next, `"${word}" after offset ${at}`).toBeGreaterThanOrEqual(at);
			at = next + word.length;
		}
		// The marked letter is one of the word's own letters.
		const pivot = await page
			.getByTestId("word")
			.locator('[data-part="pivot"]')
			.textContent();
		expect(pivot ?? "").toMatch(/\p{L}/u);
	});
}
