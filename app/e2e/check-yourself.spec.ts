import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { openHydrated } from "./hydrated.ts";
import { settled } from "./motion.ts";
import { storedSessions } from "./sessions.ts";
import { settings } from "./settings-panel.ts";
import { stubSpeech } from "./speech-stub.ts";
import { type Family, saveTheme } from "./theme.ts";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Thirty paragraphs of a hundred words: `p4w17` is the 17th word of the 5th paragraph. */
function paragraphs(count: number, size = 100): string {
	return Array.from({ length: count }, (_, p) =>
		Array.from({ length: size }, (_, w) => `p${p}w${w + 1}`).join(" "),
	).join("\n\n");
}

// At 250 WPM, 3,000 words are 12 minutes of reading: room for every flow below.
const LONG = paragraphs(30);
const PROMPTS =
	"We carried 17 lanterns. The path ran for 42 miles. The boat held 26 people.";
const BLANKS = `${PROMPTS}\n\n${"the ".repeat(3000)}`;

const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
const check = (page: Page) => page.getByTestId("check-open");
const panel = (page: Page) => page.getByTestId("check-panel");

/** How many animations a reader could see. Reduced motion cuts transitions to 0.01 ms, and one
 * of those can still be listed for a frame. */
const visibleMotion = (page: Page) =>
	panel(page).evaluate(
		(el) =>
			el
				.getAnimations({ subtree: true })
				.filter((each) => Number(each.effect?.getComputedTiming().duration) > 1)
				.length,
	);

/** Opens the reader on `text`, with the page's own clock so minutes pass in a moment. */
async function open(page: Page, text = LONG) {
	await page.clock.install();
	await openHydrated(page, "/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await button(page, "Start").click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await expect(button(page, "Play")).toBeVisible();
}

/** Plays for `time` (mm:ss) and pauses. */
async function readFor(page: Page, time: string) {
	await button(page, "Play").click();
	await expect(button(page, "Pause")).toBeVisible();
	await page.clock.fastForward(time);
	await button(page, "Pause").click();
	await expect(button(page, "Play")).toBeVisible();
}

/** The number in "123 / 3,000 words". */
async function placeWord(page: Page): Promise<number> {
	const text = (await page.getByTestId("word-count").textContent()) ?? "";
	return Number(text.split("/")[0]?.replace(/[^\d]/g, ""));
}

test.describe("Check yourself", () => {
	test("is offered on a pause after 3 minutes, covers the reader, and reads the part again", async ({
		page,
	}) => {
		await open(page);
		await expect(check(page)).toHaveCount(0);

		// Two minutes is not enough; the button is not there, and Go to has its place.
		await readFor(page, "02:00");
		await expect(check(page)).toHaveCount(0);
		const goTo = button(page, "Go to");
		const before = await goTo.boundingBox();
		const playBefore = await button(page, "Play").boundingBox();

		await button(page, "Play").click();
		await expect(button(page, "Pause")).toBeVisible();
		// While the words play it is not on the page at all.
		await expect(check(page)).toHaveCount(0);
		await page.clock.fastForward("01:10");
		await expect(check(page)).toHaveCount(0);
		await button(page, "Pause").click();
		await expect(check(page)).toBeVisible();
		// It never moves another control and never takes focus.
		expect(await goTo.boundingBox()).toEqual(before);
		expect(await button(page, "Play").boundingBox()).toEqual(playBefore);
		await expect(check(page)).not.toBeFocused();
		expect(await check(page).boundingBox()).not.toBeNull();
		const buttonBox = await check(page).boundingBox();
		const goToBox = await goTo.boundingBox();
		expect(buttonBox?.x ?? 0).toBeLessThan(goToBox?.x ?? 0);
		expect(buttonBox?.height ?? 0).toBeGreaterThanOrEqual(44);

		await check(page).click();
		await expect(panel(page)).toBeVisible();
		await expect(
			panel(page).getByRole("heading", { name: "Check yourself." }),
		).toBeFocused();
		await expect(page.getByTestId("check-amount")).toHaveText(
			/^The last (3|4) minutes you read, [\d,]+ words$/,
		);
		await expect(button(page, "Type it")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await button(page, "Just think").click();
		await expect(button(page, "Just think")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect(panel(page).getByRole("textbox")).toHaveCount(0);
		// Not a modal, and the text, the paused sentence and Play are out of reach.
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(page.getByTestId("word")).toBeHidden();
		await expect(button(page, "Play")).toHaveCount(0);
		await expect(button(page, "Rewind 10 words")).toHaveCount(0);
		// The reader's shortcuts are off: Space plays nothing.
		await page.keyboard.press("Space");
		await page.keyboard.press("f");
		await page.keyboard.press("ArrowLeft");
		await expect(panel(page)).toBeVisible();
		await expect(page.getByTestId("check-text")).toHaveCount(0);

		await button(page, "Show the text").click();
		const text = page.getByTestId("check-text");
		await expect(text).toBeVisible();
		await expect(
			page.getByRole("heading", { name: "What you read" }),
		).toBeFocused();
		await expect(button(page, "Keep reading")).toBeVisible();
		const first = (await text.locator("p").first().textContent()) ?? "";
		const paragraph = Number(/^p(\d+)w1\b/.exec(first)?.[1]);
		// It starts at a paragraph, and holds at most 1,500 words.
		expect(Number.isInteger(paragraph)).toBe(true);
		const words = (await text.textContent())?.trim().split(/\s+/).length ?? 0;
		expect(words).toBeLessThanOrEqual(1_500);
		expect(words).toBeGreaterThan(600);
		// The text shown is the text read: it runs up to the word on screen.
		const ends = await text.locator("p").last().textContent();
		expect(ends).toMatch(/^p\d+w1\b/);

		await button(page, "Read this part again").click();
		await expect(panel(page)).toHaveCount(0);
		await expect(button(page, "Pause")).toBeVisible();
		await button(page, "Pause").click();
		const at = await placeWord(page);
		expect(at).toBeGreaterThanOrEqual(paragraph * 100 + 1);
		expect(at).toBeLessThan(paragraph * 100 + 40);
		// The jump is undone like any other.
		await expect(button(page, "Undo jump")).toBeVisible();
		await button(page, "Undo jump").click();
		expect(await placeWord(page)).toBeGreaterThan(paragraph * 100 + 600);
	});

	for (const width of [320, 390, 1024]) {
		test(`moves nothing with Undo jump showing, at ${width}px`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 700 });
			await open(page);
			await button(page, "Go to").click();
			await page.getByRole("spinbutton", { name: "Percentage" }).fill("10");
			await page.getByRole("button", { name: "Jump", exact: true }).click();
			await expect(button(page, "Undo jump")).toBeVisible();
			await readFor(page, "02:00");
			const names = ["Go to", "Undo jump", "Play", "Settings"];
			const boxes = async () => {
				const found = [];
				for (const name of names) {
					found.push(await button(page, name).boundingBox());
				}
				found.push(await page.getByTestId("controls").boundingBox());
				found.push(await page.locator("[data-reading-area]").boundingBox());
				return found;
			};
			const before = await boxes();
			await readFor(page, "01:10");
			await expect(check(page)).toBeVisible();
			expect(await boxes()).toEqual(before);
		});
	}

	test("Keep reading goes on from where the reader paused", async ({
		page,
	}) => {
		await open(page);
		await readFor(page, "03:10");
		const stopped = await placeWord(page);
		await check(page).click();
		await button(page, "Show the text").click();
		await button(page, "Keep reading").click();
		await expect(panel(page)).toHaveCount(0);
		await expect(button(page, "Pause")).toBeVisible();
		await button(page, "Pause").click();
		expect(await placeWord(page)).toBeGreaterThanOrEqual(stopped);
		// A second check needs another 3 minutes.
		await expect(check(page)).toHaveCount(0);
	});

	test("Escape and Close return focus to the button", async ({ page }) => {
		await open(page);
		await readFor(page, "03:10");
		await check(page).focus();
		await page.keyboard.press("Enter");
		await expect(panel(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(panel(page)).toHaveCount(0);
		await expect(check(page)).toBeFocused();

		await page.keyboard.press("Enter");
		await expect(panel(page)).toBeVisible();
		await panel(page).getByRole("button", { name: "Close" }).click();
		await expect(check(page)).toBeFocused();

		// After the text is shown too.
		await page.keyboard.press("Enter");
		await button(page, "Show the text").click();
		await page.keyboard.press("Escape");
		await expect(check(page)).toBeFocused();
	});

	async function playFromHeadset(
		page: Page,
		draft = "",
		blanks = false,
		away = "",
	) {
		// Headless Chromium's own voice fails at once where the machine has no speech service,
		// and Listen then pauses itself: a voice that speaks keeps Listen playing.
		await stubSpeech(page);
		// Keep the handler Listen gives the device, to press play as a headset would.
		await page.addInitScript(() => {
			const set = navigator.mediaSession.setActionHandler.bind(
				navigator.mediaSession,
			);
			navigator.mediaSession.setActionHandler = (action, handler) => {
				if (action === "play" && handler) {
					Object.assign(window, { pressPlay: () => handler({ action }) });
				}
				set(action, handler);
			};
		});
		await open(page);
		await readFor(page, "03:10");
		await check(page).click();
		if (blanks) await button(page, "Fill in blanks").click();
		if (draft) await panel(page).getByRole("textbox").first().fill(draft);
		if (blanks) await button(page, "Just think").click();
		await button(page, "Listen").click();
		await page.waitForFunction(() => "pressPlay" in window);
		await expect(panel(page)).toBeVisible();
		if (away) await page.clock.fastForward(away);

		await page.evaluate(() =>
			(window as unknown as { pressPlay: () => void }).pressPlay(),
		);
	}

	test("Escape closes the settings first and keeps the draft", async ({
		page,
	}) => {
		await open(page);
		await readFor(page, "03:10");
		await check(page).click();
		const field = panel(page).getByRole("textbox");
		await field.fill("a draft");
		const menu = await settings(page);
		await page.keyboard.press("Escape");
		await expect(menu).toBeHidden();
		await expect(field).toHaveValue("a draft");
		await page.keyboard.press("Escape");
		await expect(panel(page)).toHaveCount(0);
	});

	test("keeps the field a reader is in when the blanks arrive late", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem("speeedy.check.way", JSON.stringify("blanks")),
		);
		await open(page, BLANKS);
		await button(page, "Play").click();
		await expect(button(page, "Pause")).toBeVisible();
		await page.clock.fastForward("03:10");
		// Hold the clock, so the words are still uncounted when the panel opens.
		const now = await page.evaluate(() => Date.now());
		await page.clock.pauseAt(now + 1_000);
		await button(page, "Pause").click();
		await check(page).click();
		const field = panel(page).getByRole("textbox", {
			name: /What do you remember/,
		});
		await field.focus();
		await page.clock.runFor(10_000);
		await expect(button(page, "Fill in blanks")).toBeVisible();
		await expect(field).toBeFocused();
	});

	test("pauses a headset start and keeps the draft", async ({ page }) => {
		await playFromHeadset(page, "Still writing");
		await expect(panel(page).getByRole("textbox")).toHaveValue("Still writing");
		expect(
			await page.evaluate(() => navigator.mediaSession.playbackState),
		).toBe("paused");
		await page.keyboard.press("Escape");
		await expect(check(page)).toBeFocused();
		await expect(button(page, "Play")).toBeVisible();
	});

	test("a headset start the draft refused leaves the pause as it was", async ({
		page,
	}) => {
		// Away for a minute, then a headset Play while the draft holds the reader.
		await playFromHeadset(page, "Still writing", false, "01:00");
		const before = await placeWord(page);
		await page.keyboard.press("Escape");
		await expect(check(page)).toBeFocused();
		// Play then goes back, as after any long pause.
		await button(page, "Play").click();
		await button(page, "Pause").click();
		expect(await placeWord(page)).toBeLessThan(before);
	});

	test("closes when a headset's play key starts Listen behind it", async ({
		page,
	}) => {
		await playFromHeadset(page);
		await expect(panel(page)).toHaveCount(0);
	});

	function watchDraft(page: Page, marker: string) {
		const leaks: string[] = [];
		page.on("request", (request) => {
			if (
				[
					request.url(),
					request.postData(),
					JSON.stringify(request.headers()),
				].some((value) => value?.includes(marker))
			)
				leaks.push("request");
		});
		page.on("console", (message) => {
			if (message.text().includes(marker)) leaks.push("console");
		});
		const privateState = async () => {
			const state = await page.context().storageState({ indexedDB: true });
			expect(JSON.stringify(state)).not.toContain(marker);
			expect(
				await page.evaluate(() =>
					JSON.stringify([sessionStorage, location.href]),
				),
			).not.toContain(marker);
		};
		return { leaks, privateState };
	}

	test("keeps even a hidden blank when a headset starts playback", async ({
		page,
	}) => {
		await playFromHeadset(page, "still here", true);
		await button(page, "Fill in blanks").click();
		await expect(panel(page).getByRole("textbox").first()).toHaveValue(
			"still here",
		);
		expect(
			await page.evaluate(() => navigator.mediaSession.playbackState),
		).toBe("paused");
	});

	test("fills blanks by keyboard, leaves one empty and compares without saving or sending answers", async ({
		page,
	}) => {
		await open(page, BLANKS);
		await readFor(page, "03:10");
		await check(page).focus();
		await page.keyboard.press("Enter");
		for (const name of ["Close", "Type it", "Fill in blanks"]) {
			await page.keyboard.press("Tab");
			await expect(
				panel(page).getByRole("button", { name, exact: true }),
			).toBeFocused();
		}
		await page.keyboard.press("Enter");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		const fields = panel(page).getByRole("textbox");
		await expect(fields).toHaveCount(3);
		for (const [i, sentence] of [
			"We carried blank lanterns.",
			"The path ran for blank miles.",
			"The boat held blank people.",
		].entries()) {
			await expect(fields.nth(i)).toHaveAccessibleName(`Blank ${i + 1}`);
			await expect(fields.nth(i)).toHaveAccessibleDescription(
				`${sentence} Nothing you write here is saved.`,
			);
		}
		await expect(fields.first()).toBeFocused();
		await expect(panel(page).locator(".prompts")).not.toContainText(/17|42|26/);
		const marker = "privateBlank63418";
		const { leaks, privateState } = watchDraft(page, marker);
		const draft = `<img src="/${marker}">`;
		await page.keyboard.type("17");
		await page.keyboard.press("Tab");
		await page.keyboard.type(draft);
		await page.keyboard.press("Escape");
		await expect(button(page, "Show the text")).toBeFocused();
		await page.keyboard.press("Enter");
		const answer = page.getByRole("region", { name: "What you wrote" });
		await expect(answer.getByRole("heading")).toBeFocused();
		await expect(answer.locator("img")).toHaveCount(0);
		await expect(answer.locator("p")).toHaveText([
			"We carried 17 lanterns.",
			`The path ran for ${draft} miles.`,
			"The word was: 42",
			"The boat held ____ people.",
			"You left this empty. The word was: 26",
		]);
		await expect(page.getByTestId("check-text").locator("mark")).toHaveText([
			"17",
		]);
		await expect(
			page.getByTestId("check-text").locator("p").first(),
		).toHaveText(PROMPTS);
		await privateState();
		await page.keyboard.press("Escape");
		await expect(check(page)).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(button(page, "Fill in blanks")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect(fields.nth(1)).toHaveValue("");
		for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
		await expect(fields.first()).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(button(page, "Show the text")).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(check(page)).toBeFocused();
		await privateState();
		expect(leaks).toEqual([]);
	});

	test("does not exclude Quiz me's label from blanks when Quiz me is not shown", async ({
		page,
	}) => {
		const text = `It was Quiz there. It was Beta there. It was 17 there.\n\n${"the ".repeat(3000)}`;
		await open(page, text);
		await readFor(page, "03:10");
		await check(page).click();
		await button(page, "Fill in blanks").click();
		const fields = panel(page).getByRole("textbox");
		await expect(fields).toHaveCount(3);
		await expect(fields.nth(0)).toHaveAccessibleDescription(
			"It was blank there. Nothing you write here is saved.",
		);
		await expect(panel(page).locator(".prompts")).not.toContainText(
			/Quiz|Beta|17/,
		);
	});

	test("leaves out blanks on plain text without changing the saved choice", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem("speeedy.check.way", JSON.stringify("blanks")),
		);
		await open(page, "the ".repeat(3000));
		await readFor(page, "03:10");
		await check(page).click();
		await expect(button(page, "Fill in blanks")).toHaveCount(0);
		await expect(button(page, "Type it")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(
			await page.evaluate(() => localStorage.getItem("speeedy.check.way")),
		).toBe(JSON.stringify("blanks"));
	});

	test("compares plain text without storing or sending the answer, then forgets it", async ({
		page,
	}) => {
		await open(page);
		await readFor(page, "03:10");
		await check(page).click();
		const marker = "privateNote83174";
		const draft = `P0W8\n<img src="/${marker}"> &`;
		const { leaks, privateState } = watchDraft(page, marker);
		const field = panel(page).getByRole("textbox", {
			name: /What do you remember/,
		});
		await field.fill(draft);
		await button(page, "Show the text").click();
		const answer = page.getByRole("region", { name: "What you wrote" });
		const original = page.getByRole("region", { name: "What you read" });
		await expect(answer.getByRole("heading")).toBeFocused();
		expect(await answer.locator("p").first().textContent()).toBe(draft);
		await expect(answer.locator("img")).toHaveCount(0);
		await expect(original.locator("mark")).toHaveText(["p0w8"]);
		await expect(original.locator("p").first()).toHaveText(paragraphs(1));
		await expect(original.locator("mark")).toHaveCSS(
			"text-decoration-line",
			"underline",
		);
		await expect(original.locator("mark")).toHaveCSS("font-weight", "800");
		await privateState();
		await panel(page).getByRole("button", { name: "Close" }).click();
		await check(page).click();
		await expect(field).toHaveValue("");
		await button(page, "Show the text").click();
		await expect(original).toBeVisible();
		await expect(original.locator("mark")).toHaveCount(0);
		await privateState();
		expect(leaks).toEqual([]);
	});

	test("remembers the choice and leaves the field on the first Escape", async ({
		page,
	}) => {
		await open(page);
		await readFor(page, "03:10");
		await check(page).focus();
		await page.keyboard.press("Enter");
		for (const name of ["Close", "Type it", "Fill in blanks", "Just think"]) {
			await page.keyboard.press("Tab");
			await expect(
				panel(page).getByRole("button", { name, exact: true }),
			).toBeFocused();
		}
		await page.keyboard.press("Enter");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Enter");
		await expect(button(page, "Just think")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		const field = panel(page).getByRole("textbox");
		await expect(field).toBeFocused();
		await page.keyboard.type("p0w10");
		await page.keyboard.press("Escape");
		await expect(button(page, "Show the text")).toBeFocused();
		await expect(field).toHaveValue("p0w10");
		await page.keyboard.press("Escape");
		await expect(check(page)).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(field).toHaveValue("");
		await expect(button(page, "Type it")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
		await expect(field).toBeFocused();
		await page.keyboard.type("p0w10");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(panel(page).locator("mark")).toHaveText(["p0w10"]);
		await page.keyboard.press("Tab");
		await expect(button(page, "Keep reading")).toBeFocused();
	});

	test("works by keyboard alone", async ({ page }) => {
		await open(page);
		await readFor(page, "03:10");
		await check(page).focus();
		await page.keyboard.press("Enter");
		// Choose Just think, then walk the actions in order.
		const named = () =>
			page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
		await page.keyboard.press("Tab");
		expect(await named()).toBe("Close");
		await page.keyboard.press("Tab");
		expect(await named()).toBe("Type it");
		await page.keyboard.press("Tab");
		expect(await named()).toBe("Fill in blanks");
		await page.keyboard.press("Tab");
		expect(await named()).toBe("Just think");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Tab");
		expect(await named()).toBe("Show the text");
		await page.keyboard.press("Tab");
		expect(await named()).toBe("Don't offer this again");
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Enter"); // Show the text
		await page.keyboard.press("Tab");
		expect(await named()).toBe("Keep reading");
		await page.keyboard.press("Tab");
		expect(await named()).toBe("Read this part again");
		await expect(page.getByTestId("check-text")).toBeVisible();
	});

	test("is not offered once the reader jumps, until another 3 minutes pass", async ({
		page,
	}) => {
		await open(page);
		await readFor(page, "02:30");
		await button(page, "Go to").click();
		await page.getByRole("spinbutton", { name: "Percentage" }).fill("50");
		await page.getByRole("button", { name: "Jump", exact: true }).click();
		await readFor(page, "01:00");
		await expect(check(page)).toHaveCount(0);
		await readFor(page, "02:10");
		await expect(check(page)).toBeVisible();
	});

	test("is not offered again until another 3 minutes have been played", async ({
		page,
	}) => {
		await open(page);
		await readFor(page, "03:10");
		await check(page).click();
		await panel(page).getByRole("button", { name: "Close" }).click();
		// Still there to press again until the reader plays.
		await expect(check(page)).toBeVisible();
		await readFor(page, "02:00");
		await expect(check(page)).toHaveCount(0);
		await readFor(page, "01:10");
		await expect(check(page)).toBeVisible();
	});

	test("counts a passage once as shown, opened and finished, with the way and nothing else", async ({
		page,
	}) => {
		const sent: { event: string; properties: Record<string, unknown> }[] = [];
		await page.route("**/api/e", async (route) => {
			sent.push(...route.request().postDataJSON().events);
			await route.fulfill({ status: 204 });
		});
		const checks = () =>
			sent
				.filter(({ event }) => event.startsWith("check_"))
				.map(({ event, properties }) => [
					event,
					Object.fromEntries(
						Object.entries(properties).filter(
							([key]) => !key.startsWith("exp_"),
						),
					),
				]);
		await open(page);
		await readFor(page, "03:10");
		await expect(check(page)).toBeVisible();
		await readFor(page, "00:10");
		await check(page).click();
		await panel(page).getByRole("textbox").fill("p0w8 secret");
		await button(page, "Show the text").click();
		await panel(page).getByRole("button", { name: "Close" }).click();
		// The same passage again, another way: nothing more is counted.
		await check(page).click();
		await button(page, "Just think").click();
		await button(page, "Show the text").click();
		await panel(page).getByRole("button", { name: "Close" }).click();
		await page.clock.runFor(30_000);
		await expect.poll(checks).toEqual([
			["check_shown", {}],
			["check_opened", {}],
			["check_finished", { way: "type" }],
		]);
	});

	test("leaves Sessions, goals, stats and storage alone when the choice stays the same", async ({
		page,
	}) => {
		await open(page);
		await readFor(page, "03:10");
		const before = await page.evaluate(() => ({ ...localStorage }));
		const sessions = await storedSessions(page);
		await check(page).click();
		await button(page, "Show the text").click();
		await page.keyboard.press("Escape");
		await expect(check(page)).toBeFocused();
		const after = await page.evaluate(() => ({ ...localStorage }));
		expect(after).toEqual(before);
		// Whatever Sessions the reading made are as they were: checking added none and changed none.
		expect(await storedSessions(page)).toEqual(sessions);
	});

	test("can be turned off from the panel, and back on in the settings", async ({
		page,
	}) => {
		await open(page);
		await readFor(page, "03:10");
		await check(page).click();
		await button(page, "Don't offer this again").click();
		await expect(panel(page).getByRole("status")).toContainText(
			"reader's settings",
		);
		await expect(button(page, "Don't offer this again")).toHaveCount(0);
		await expect(button(page, "Show the text")).toBeFocused();
		await panel(page).getByRole("button", { name: "Close" }).click();
		await expect(check(page)).toHaveCount(0);
		await expect(button(page, "Play")).toBeFocused();

		// It stays off for this device, in a new visit too.
		// The Library gives the text back, so the visit goes straight to reading.
		await openHydrated(page, "/reader");
		await expect(page.getByTestId("word")).toHaveText(/\S/);
		await readFor(page, "03:10");
		await expect(check(page)).toHaveCount(0);

		// The switch is in the reader's settings, on this device.
		const panelSettings = await settings(page);
		const toggle = panelSettings.getByRole("checkbox", {
			name: "Offer Check yourself",
		});
		await expect(toggle).not.toBeChecked();
		await toggle.check();
		await expect(check(page)).toBeVisible();
		await toggle.uncheck();
		await expect(check(page)).toHaveCount(0);
	});

	test("is offered on the finish screen under the numbers, for 200 words or more", async ({
		page,
	}) => {
		await open(page, paragraphs(3, 100));
		await button(page, "Play").click();
		await page.clock.fastForward("01:30");
		const done = page.getByRole("region", { name: "Session done" });
		await expect(done).toBeVisible();
		const inside = done.getByRole("button", { name: "Check yourself" });
		await expect(inside).toBeVisible();
		// One button, not two.
		await expect(check(page)).toHaveCount(1);
		await inside.click();
		await expect(panel(page)).toBeVisible();
		await button(page, "Show the text").click();
		// Nothing left to keep reading: the one way on is to read it again.
		await expect(button(page, "Keep reading")).toHaveCount(0);
		await expect(page.getByTestId("check-text")).toContainText("p2w100");
		await page.keyboard.press("Escape");
		await expect(inside).toBeFocused();

		// Closing the panel of numbers leaves the button where it is on every pause.
		await done.getByRole("button", { name: "Close" }).click();
		await expect(check(page)).toBeVisible();
	});

	test("is not offered on the finish screen of a short text", async ({
		page,
	}) => {
		await open(page, paragraphs(1, 150));
		await button(page, "Play").click();
		await page.clock.fastForward("01:30");
		await expect(
			page.getByRole("region", { name: "Session done" }),
		).toBeVisible();
		await expect(check(page)).toHaveCount(0);
	});

	test("works on text in another script and direction", async ({ page }) => {
		const arabic = Array.from({ length: 3 }, (_, p) =>
			Array.from({ length: 100 }, (_, w) => `مرحبا${p}${w}`).join(" "),
		).join("\n\n");
		await open(page, arabic);
		await button(page, "Play").click();
		await page.clock.fastForward("01:30");
		const done = page.getByRole("region", { name: "Session done" });
		await done.getByRole("button", { name: "Check yourself" }).click();
		await button(page, "Fill in blanks").click();
		const field = panel(page).getByRole("textbox").first();
		await field.fill("نهر");
		expect(await field.evaluate((el) => getComputedStyle(el).direction)).toBe(
			"rtl",
		);
		await button(page, "Show the text").click();
		await expect(
			page.getByRole("region", { name: "What you wrote" }),
		).toContainText("نهر");
		const text = page.getByTestId("check-text");
		await expect(text).toContainText("مرحبا0");
		await expect(text.locator("p").first()).toHaveAttribute("dir", "auto");
		const direction = await text
			.locator("p")
			.first()
			.evaluate((paragraph) => getComputedStyle(paragraph).direction);
		expect(direction).toBe("rtl");
	});

	test("fits 320px and keeps still under reduced motion", async ({ page }) => {
		await page.setViewportSize({ width: 320, height: 640 });
		await page.emulateMedia({ reducedMotion: "reduce" });
		await open(page);
		await readFor(page, "03:10");
		const row = await page.getByTestId("controls").boundingBox();
		const where = await check(page).boundingBox();
		expect(where).not.toBeNull();
		expect((where?.x ?? 0) + (where?.width ?? 0)).toBeLessThanOrEqual(320);
		expect(where?.x ?? -1).toBeGreaterThanOrEqual(0);
		expect(where?.y ?? 0).toBeGreaterThan(row?.y ?? 0);
		await check(page).click();
		for (const step of [0, 1]) {
			if (step === 1) await button(page, "Show the text").click();
			const overflow = await page.evaluate(() => ({
				across:
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			}));
			expect(overflow.across).toBeLessThanOrEqual(0);
			expect(await visibleMotion(page)).toBe(0);
			const box = await panel(page).boundingBox();
			expect(box?.width ?? 0).toBeLessThanOrEqual(320);
			const buttons = panel(page).getByRole("button");
			for (const each of await buttons.all()) {
				const size = await each.boundingBox();
				expect(size?.height ?? 0).toBeGreaterThanOrEqual(43.5);
				expect(size?.x ?? -1).toBeGreaterThanOrEqual(0);
				expect((size?.x ?? 0) + (size?.width ?? 0)).toBeLessThanOrEqual(320);
			}
		}
	});
});

test("compares at 320px with a Custom Theme and reduced motion", async ({
	page,
}) => {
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
	await open(page);
	await readFor(page, "03:10");
	await check(page).click();
	await expect(panel(page)).toHaveCSS("background-color", "rgb(255, 251, 238)");
	await button(page, "Fill in blanks").click();
	await panel(page).getByRole("textbox").first().fill("notes".repeat(50));
	await expectBlankLayout(page);
	await button(page, "Show the text").click();
	await expectBlankLayout(page);
	await page.keyboard.press("Escape");
	await check(page).click();
	await button(page, "Type it").click();
	await panel(page)
		.getByRole("textbox")
		.fill(`p0w8 ${"notes".repeat(50)}`);
	await button(page, "Show the text").click();
	const answer = page.getByRole("region", { name: "What you wrote" });
	const original = page.getByRole("region", { name: "What you read" });
	await expect(original.locator("mark")).toHaveText(["p0w8"]);
	expect((await original.boundingBox())?.y).toBeGreaterThan(
		(await answer.boundingBox())?.y ?? 0,
	);
	expect(
		await panel(page).evaluate((el) => el.scrollWidth - el.clientWidth),
	).toBe(0);
	expect(await visibleMotion(page)).toBe(0);
	expect(
		(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
	).toEqual([]);
});

async function expectBlankLayout(page: Page) {
	expect(
		await panel(page).evaluate((el) => el.scrollWidth - el.clientWidth),
	).toBe(0);
	expect(await visibleMotion(page)).toBe(0);
	expect(
		(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
	).toEqual([]);
}

const families: Family[] = ["speeedy", "editorial", "cozy"];
for (const family of families) {
	for (const appearance of ["light", "dark"] as const) {
		test(`blanks fit one row at 320px in ${family} ${appearance}`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 320, height: 640 });
			await page.emulateMedia({ reducedMotion: "reduce" });
			await saveTheme(page, family, appearance);
			await open(page, BLANKS);
			await readFor(page, "03:10");
			await check(page).click();
			await button(page, "Fill in blanks").click();
			const choices = panel(page).getByRole("group").getByRole("button");
			await expect(choices).toHaveText([
				"Type it",
				"Fill in blanks",
				"Just think",
			]);
			const tops = await choices.evaluateAll((buttons) =>
				buttons.map((el) => el.getBoundingClientRect().top),
			);
			expect(new Set(tops).size).toBe(1);
			for (const field of await panel(page).getByRole("textbox").all())
				expect((await field.boundingBox())?.height).toBeGreaterThanOrEqual(44);
			await expectBlankLayout(page);
			await panel(page).getByRole("textbox").first().fill("17");
			await button(page, "Show the text").click();
			await expectBlankLayout(page);
		});
		test(`passes axe at 390px and 1440px in ${family} ${appearance}`, async ({
			page,
		}) => {
			await saveTheme(page, family, appearance);
			await open(page);
			await readFor(page, "03:10");
			for (const [width, height] of [
				[390, 844],
				[1440, 900],
			] as const) {
				await page.setViewportSize({ width, height });
				await settled(page);
				expect(
					(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
					`paused, ${width}px`,
				).toEqual([]);
				await check(page).click();
				await settled(page);
				expect(
					(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
					`panel, ${width}px`,
				).toEqual([]);
				await panel(page).getByRole("textbox").fill("P0W8");
				await button(page, "Show the text").click();
				await expect(panel(page).locator("mark")).toHaveText(["p0w8"]);
				await settled(page);
				expect(
					(await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations,
					`text, ${width}px`,
				).toEqual([]);
				await page.keyboard.press("Escape");
				await expect(check(page)).toBeFocused();
			}
		});
	}
}
