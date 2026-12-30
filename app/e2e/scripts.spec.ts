import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { recordedWords, recordWords } from "./words.ts";

// Arabic separates words with spaces. Repeated so that a slow runner cannot reach the end
// before the test pauses.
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

/** Open a text through the Library's paste box, paused on the first word. */
async function open(page: Page, text: string) {
	await page.goto("/library");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page).toHaveURL(/\/reader$/);
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

for (const [language, text, letter] of [
	["Arabic", "القراءة", "ق"],
	["Hebrew", "שלום", "ל"],
] as const) {
	test(`RSVP draws ${language} right to left around the marked letter`, async ({
		page,
	}) => {
		await open(page, `${text} ${text} ${text}.`);
		await settled(page);
		const word = page.getByTestId("word");
		await expect(word).toHaveText(text);
		const marked = word.locator('[data-part="pivot"]');
		await expect(marked).toHaveText(letter);
		const [before, pivot, after] = await Promise.all([
			word.locator('[data-part="before"]').boundingBox(),
			marked.boundingBox(),
			word.locator('[data-part="after"]').boundingBox(),
		]);
		const stage = await page.getByTestId("stage").boundingBox();
		if (!stage || !before || !pivot || !after)
			throw new Error("The word is hidden");
		await expect(word).toHaveCSS("direction", "rtl");
		await expect(marked).not.toHaveCSS(
			"color",
			await word.evaluate((node) => getComputedStyle(node).color),
		);
		expect(Math.abs(before.x - (pivot.x + pivot.width))).toBeLessThan(1);
		expect(Math.abs(after.x + after.width - pivot.x)).toBeLessThan(1);
		expect(
			Math.abs(pivot.x + pivot.width / 2 - (stage.x + stage.width / 2)),
		).toBeLessThan(1);

		if (language === "Arabic") {
			// Joiners on both sides give us the medial ق in this browser's fallback font.
			const { joined, isolated, whole } = await word.evaluate((node) => {
				const sample = document.createElement("span");
				sample.style.position = "absolute";
				sample.style.width = "max-content";
				node.append(sample);
				const width = (text: string) => {
					sample.textContent = text;
					return sample.getBoundingClientRect().width;
				};
				const joined = width("\u200dق\u200d");
				const isolated = width("ق");
				const whole = width("القراءة");
				sample.remove();
				return { joined, isolated, whole };
			});
			expect(Math.abs(joined - isolated)).toBeGreaterThan(1);
			expect(Math.abs(pivot.width - joined)).toBeLessThan(1);
			expect(Math.abs(before.x + before.width - after.x - whole)).toBeLessThan(
				1,
			);
		}
	});
}

for (const mode of ["Listen", "Pacer"]) {
	test(`${mode} follows each paragraph's direction in Hebrew and English (ticket 140)`, async ({
		page,
	}) => {
		const hebrew = "שלום לכולם.";
		const english = "She said “שלום לכולם” as she walked in.";
		const names = "היום נפגשתי עם Alice ועם Bob.";
		await open(page, [hebrew, english, names].join("\n\n"));
		await page
			.getByRole("group", { name: "Reading Mode" })
			.getByRole("button", { name: mode })
			.click();
		const paragraphs = page
			.getByTestId(mode.toLowerCase())
			.getByRole("paragraph");
		await expect(paragraphs).toHaveText([hebrew, english, names]);
		expect(
			await paragraphs.evaluateAll((blocks) =>
				blocks.map((block) => getComputedStyle(block).direction),
			),
		).toEqual(["rtl", "ltr", "rtl"]);
	});
}

async function read(page: Page, text: string): Promise<string[]> {
	await open(page, text);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await page.waitForTimeout(2500);
	await page.getByRole("button", { name: "Pause" }).click();
	return recordedWords(page);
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
		// A script the splitter cannot break shows as one long "word"; none of these words
		// is 12 characters long.
		expect(words.length).toBeGreaterThanOrEqual(4);
		for (const word of words) {
			expect(sample.text).toContain(word.replace(/\s+/g, ""));
			expect(Array.from(word).length).toBeLessThan(12);
		}
		// A splitter that loses its place in a text without spaces shows words out of order.
		let at = 0;
		for (const word of words) {
			const next = sample.text.indexOf(word, at);
			expect(next, `"${word}" after offset ${at}`).toBeGreaterThanOrEqual(at);
			at = next + word.length;
		}
		// A pivot picked by counting UTF-16 units could land on half a character or on
		// punctuation; it must be a letter taken from the word on screen.
		const shown = page.getByTestId("word");
		const pivot =
			(await shown.locator('[data-part="pivot"]').textContent()) ?? "";
		expect(pivot).toMatch(/^\p{L}\p{M}*$/u);
		expect(await shown.textContent()).toContain(pivot);
	});
}
