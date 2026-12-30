import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { settings } from "./settings-panel";

const TEXT =
	'Reading "quietly" (every evening) matters. Another sentence follows here, with more words.';

// One long last sentence, so a short text is still playing when Pause is pressed.
const FILLER = ` And ${Array.from({ length: 80 }, (_, i) => `w${i + 1}`).join(" ")}`;

const word = (page: Page) => page.getByTestId("word");
const stage = (page: Page) => page.getByTestId("stage");

/** Paste a text and pause on its first word, so each change can be looked at. */
async function openPaused(page: Page, text = TEXT) {
	await page.goto("/reader");
	await start(page, text);
}

/** From the paste box: start the text and pause on its first word. */
async function start(page: Page, text: string) {
	await page.getByRole("textbox", { name: "Text to read" }).fill(text + FILLER);
	// Exact: with texts kept, the Library's cards have Start buttons of their own.
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(word(page)).toHaveText(/\S/);
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();
	// The pause may land on a later word: go back, sentence by sentence, to the first.
	for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
}

const box = (panel: Locator, name: string) =>
	panel.getByRole("checkbox", { name, exact: true });
const spin = (panel: Locator, name: string) =>
	panel.getByRole("spinbutton", { name });

/** Type a number and leave the field, which commits it. */
async function type(field: Locator, value: string) {
	await field.fill(value);
	await field.press("Tab");
}

const css = (target: Locator, property: string) =>
	target.evaluate(
		(node, name) => getComputedStyle(node).getPropertyValue(name),
		property,
	);

/** The centre of the pivot letter's glyph, without the letter spacing that trails it. */
async function pivotCentre(page: Page) {
	const pivot = word(page).locator('[data-part="pivot"]');
	const box = await pivot.boundingBox();
	if (!box) throw new Error("nothing to measure");
	const spacing = Number.parseFloat(await css(pivot, "letter-spacing")) || 0;
	return box.x + (box.width - spacing) / 2;
}

/** Where that centre sits, left to right, as a fraction of the stage's width. */
async function pivotAt(page: Page) {
	const centre = await pivotCentre(page);
	const frame = await stage(page).boundingBox();
	if (!frame) throw new Error("nothing to measure");
	return (centre - frame.x) / frame.width;
}

test.describe("display settings", () => {
	test("lists every Display and Words setting with its 1.x default or ours", async ({
		page,
	}) => {
		await openPaused(page);
		const open = await settings(page);
		await expect(open.getByRole("heading", { name: "Display" })).toBeVisible();
		await expect(open.getByRole("combobox", { name: "Font" })).toHaveValue(
			"theme",
		);
		await expect(open.getByRole("combobox", { name: "Font" })).toContainText(
			"JetBrains MonoFira MonoSource Code ProInconsolataIBM Plex Mono",
		);
		await expect(box(open, "Dyslexia font")).not.toBeChecked();
		await expect(spin(open, "Text size")).toHaveValue("100");
		await expect(spin(open, "Font weight")).toHaveValue("600");
		await expect(spin(open, "Letter spacing")).toHaveValue("0.00");
		await expect(spin(open, "ORP offset")).toHaveValue("0");
		await expect(box(open, "Colour the ORP")).toBeChecked();
		await expect(open.getByLabel("ORP colour")).toBeVisible();
		await expect(box(open, "Guide marks")).toBeChecked();
		await expect(box(open, "Hide trailing punctuation")).not.toBeChecked();
		await expect(open.getByTestId("chunk")).toHaveText("1");
		await expect(box(open, "Bionic emphasis")).not.toBeChecked();
		await expect(open.getByRole("radio", { name: "Balanced" })).toBeChecked();
		await expect(box(open, "Peripheral context")).not.toBeChecked();
		await expect(box(open, "Colour quotes")).not.toBeChecked();
		await expect(box(open, "Colour asides")).not.toBeChecked();
	});

	test("changes only what is drawn: the word, the place and the Timeline stay", async ({
		page,
	}) => {
		await openPaused(page);
		await expect(word(page)).toHaveText("Reading");
		const open = await settings(page);
		await box(open, "Colour the ORP").uncheck();
		await box(open, "Bionic emphasis").check();
		await box(open, "Dyslexia font").check();
		await expect(word(page).locator("b").first()).toBeVisible();
		await expect(word(page)).toHaveText("Reading");
		expect(await css(word(page), "font-family")).toContain("OpenDyslexic");
		const pivot = word(page).locator('[data-part="pivot"]');
		expect(await css(pivot, "color")).toBe(await css(word(page), "color"));
		expect(
			await page.evaluate(
				() => performance.getEntriesByName("speeedy:rebuild").length,
			),
		).toBe(0);
	});

	test("applies the face, size, weight and spacing live", async ({ page }) => {
		// Editorial reads in a proportional face, so a monospace pick changes the size.
		await page.addInitScript(() =>
			localStorage.setItem("speeedy.theme", "editorial"),
		);
		await openPaused(page);
		const open = await settings(page);
		const size = Number.parseFloat(await css(word(page), "font-size"));
		await open
			.getByRole("combobox", { name: "Font" })
			.selectOption("ibm-plex-mono");
		await type(spin(open, "Font weight"), "400");
		await type(spin(open, "Letter spacing"), "0.1");
		// The pivot letter stays on the centre line whatever the face and spacing.
		await expect.poll(() => pivotAt(page)).toBeCloseTo(0.5, 2);
		await type(spin(open, "Text size"), "150");
		expect(await css(word(page), "font-family")).toContain("IBM Plex Mono");
		// A chosen monospace face is set a little smaller, as the Speeedy Theme's is.
		await expect
			.poll(async () => Number.parseFloat(await css(word(page), "font-size")))
			.toBeCloseTo(size * 0.86 * 1.5, 0);
		expect(await css(word(page), "font-weight")).toBe("400");
		expect(
			Number.parseFloat(await css(word(page), "letter-spacing")),
		).toBeGreaterThan(0);
		// The chosen face is fetched, not left to a fallback.
		expect(
			await page.evaluate(async () => {
				await document.fonts.ready;
				return document.fonts.check('400 40px "IBM Plex Mono"');
			}),
		).toBe(true);
	});

	test("moves the pivot letter off the centre line by the pivot offset", async ({
		page,
	}) => {
		await openPaused(page);
		await expect.poll(() => pivotAt(page)).toBeCloseTo(0.5, 2);
		const open = await settings(page);
		await type(spin(open, "ORP offset"), "10");
		await expect.poll(() => pivotAt(page)).toBeCloseTo(0.6, 2);
		await type(spin(open, "ORP offset"), "-10");
		await expect.poll(() => pivotAt(page)).toBeCloseTo(0.4, 2);
	});

	test("colours the pivot with the reader's colour, and draws guide marks until they are turned off", async ({
		page,
	}) => {
		await openPaused(page);
		const open = await settings(page);
		const pivot = word(page).locator('[data-part="pivot"]');
		await open.getByLabel("ORP colour").fill("#0055aa");
		await expect.poll(() => css(pivot, "color")).toBe("rgb(0, 85, 170)");
		await open
			.getByRole("button", { name: "Theme colour for the ORP" })
			.click();
		await expect.poll(() => css(pivot, "color")).not.toBe("rgb(0, 85, 170)");
		const marks = () =>
			pivot.evaluate((node) => getComputedStyle(node, "::before").content);
		// 1.x draws them by default.
		expect(await marks()).toBe('""');
		await box(open, "Guide marks").uncheck();
		await expect.poll(marks).toBe("none");
		await box(open, "Guide marks").check();
		await expect.poll(marks).toBe('""');
	});

	test("hides trailing punctuation", async ({ page }) => {
		await openPaused(page, "Stop, now. Then go.");
		await expect(word(page)).toHaveText("Stop,");
		const open = await settings(page);
		await box(open, "Hide trailing punctuation").check();
		await expect(word(page)).toHaveText("Stop");
	});

	test("moves the focus position within the word", async ({ page }) => {
		await openPaused(page);
		const pivot = word(page).locator('[data-part="pivot"]');
		await expect(pivot).toHaveText("a");
		const open = await settings(page);
		await open.getByRole("radio", { name: "Late" }).check();
		await expect(pivot).toHaveText("d");
		await open.getByRole("radio", { name: "Early" }).check();
		await expect(pivot).toHaveText("e");
	});

	test("shows the words around the flash, one to three each side", async ({
		page,
	}) => {
		await openPaused(page, "one two three four five six seven eight nine ten.");
		// Read on past the third word, so there are words on both sides.
		await page.keyboard.press("Space");
		await expect(word(page)).not.toHaveText(/^(one|two|three)$/, {
			timeout: 10_000,
		});
		await page.keyboard.press("Space");
		const shown = await word(page).textContent();
		const open = await settings(page);
		await box(open, "Peripheral context").check();
		const before = page.getByTestId("peripheral-before");
		const after = page.getByTestId("peripheral-after");
		await expect(before).toHaveText(/^\S+$/);
		await type(spin(open, "Words each side"), "3");
		await expect(before).toHaveText(/^\S+ \S+ \S+$/);
		await expect(after).toHaveText(/^\S+ \S+ \S+$/);
		await expect(word(page)).toHaveText(shown ?? "");
		await box(open, "Peripheral context").uncheck();
		await expect(before).toHaveCount(0);
	});

	test("colours quotes and asides, each with its own colour", async ({
		page,
	}) => {
		const side = word(page).locator('[data-part="after"]');
		await openPaused(page, '"Quoted" words.');
		await expect(word(page)).toHaveText('"Quoted"');
		const open = await settings(page);
		const plain = await css(side, "color");
		await box(open, "Colour quotes").check();
		await expect.poll(() => css(side, "color")).not.toBe(plain);
		await open.getByLabel("Quote colour").fill("#116611");
		await expect.poll(() => css(side, "color")).toBe("rgb(17, 102, 17)");
		await box(open, "Colour asides").check();
		await open.getByLabel("Aside colour").fill("#661166");
		await expect.poll(() => css(side, "color")).toBe("rgb(17, 102, 17)");

		await open.getByRole("button", { name: "Close settings" }).click();
		await page.getByRole("button", { name: "New text", exact: true }).click();
		await start(page, "(Aside) words.");
		await expect(word(page)).toHaveText("(Aside)");
		await expect.poll(() => css(side, "color")).toBe("rgb(102, 17, 102)");
	});

	test("never draws a quote in a colour the ground swallows", async ({
		page,
	}) => {
		const side = word(page).locator('[data-part="after"]');
		await openPaused(page, '"Quoted" words.');
		await expect(word(page)).toHaveText('"Quoted"');
		const open = await settings(page);
		await box(open, "Colour quotes").check();
		// The theme's own colour for quotes, before any pick.
		const themed = await expect
			.poll(() => css(side, "color"))
			.not.toBe("")
			.then(() => css(side, "color"));
		// A colour close to the light ground, picked for quotes: about 1:1, so it is not used.
		await open.getByLabel("Quote colour").fill("#eff1f1");
		await expect.poll(() => css(side, "color")).toBe(themed);
		expect(themed).not.toBe("rgb(239, 241, 241)");
		// A colour that can be read is used.
		await open.getByLabel("Quote colour").fill("#116611");
		await expect.poll(() => css(side, "color")).toBe("rgb(17, 102, 17)");
	});

	test("keeps every setting across a reload", async ({ page }) => {
		await openPaused(page);
		let open = await settings(page);
		await type(spin(open, "Text size"), "130");
		await box(open, "Bionic emphasis").check();
		await box(open, "Peripheral context").check();
		await open
			.getByRole("combobox", { name: "Font" })
			.selectOption("fira-mono");
		// The reader comes back to the same text.
		await page.reload();
		await expect(word(page).locator("b").first()).toBeVisible();
		await expect(page.getByTestId("peripheral-after")).toBeVisible();
		expect(await css(word(page), "font-family")).toContain("Fira Mono");
		open = await settings(page);
		await expect(spin(open, "Text size")).toHaveValue("130");
		await expect(box(open, "Bionic emphasis")).toBeChecked();
		await expect(box(open, "Peripheral context")).toBeChecked();
	});

	test("gives Pacer the face, size and spacing settings, and no word aids", async ({
		page,
	}) => {
		await openPaused(page);
		const open = await settings(page);
		await page
			.getByTestId("reader-strip")
			.getByRole("button", { name: "Pacer" })
			.click();
		await expect(box(open, "Bionic emphasis")).toHaveCount(0);
		await expect(spin(open, "ORP offset")).toHaveCount(0);
		const text = page.getByTestId("pacer").locator("p").first();
		const size = Number.parseFloat(await css(text, "font-size"));
		await box(open, "Dyslexia font").check();
		await type(spin(open, "Text size"), "140");
		expect(await css(text, "font-family")).toContain("OpenDyslexic");
		await expect
			.poll(async () => Number.parseFloat(await css(text, "font-size")))
			.toBeCloseTo(size * 1.4, 0);
	});
});

test.describe("a pivot offset on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 } });

	// A word too wide for its side moves off the line; no letter is cut off the screen.
	for (const offset of ["-30", "30"]) {
		test(`keeps the words on screen at ${offset}`, async ({ page }) => {
			await openPaused(page, "lantern light.");
			const open = await settings(page);
			await type(spin(open, "ORP offset"), offset);
			await box(open, "Peripheral context").check();
			const onScreen = async (target: Locator) => {
				const found = await target.boundingBox();
				return !!found && found.x >= 0 && found.x + found.width <= 390;
			};
			for (const part of [
				word(page).locator('[data-part="before"]'),
				word(page).locator('[data-part="after"]'),
				page.getByTestId("peripheral-after"),
			]) {
				await expect.poll(() => onScreen(part)).toBe(true);
			}
		});
	}
});

for (const [name, viewport] of [
	["390px", { width: 390, height: 844 }],
	["desktop", { width: 1440, height: 900 }],
] as const) {
	test.describe(`display settings at ${name}`, () => {
		test.use({ viewport });

		test("pass axe with every aid on, and never scroll the page", async ({
			page,
		}) => {
			await openPaused(page);
			const open = await settings(page);
			for (const label of [
				"Dyslexia font",
				"Guide marks",
				"Bionic emphasis",
				"Peripheral context",
				"Colour quotes",
				"Colour asides",
			]) {
				await box(open, label).check();
			}
			await type(spin(open, "ORP offset"), "-8");
			const results = await new AxeBuilder({ page }).analyze();
			expect(results.violations).toEqual([]);
			const overflow = () =>
				page.evaluate(() => [
					document.documentElement.scrollWidth - window.innerWidth,
					document.documentElement.scrollHeight - window.innerHeight,
				]);
			expect(await overflow()).toEqual([0, 0]);
			await open.getByRole("button", { name: "Close settings" }).click();
			await page.keyboard.press("f");
			expect(await overflow()).toEqual([0, 0]);
		});
	});
}
