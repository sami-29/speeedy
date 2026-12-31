import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settings } from "./settings-panel.ts";

// "s7a s7b s7c." The number is the sentence and the letter the place inside it.
const TEXT = Array.from(
	{ length: 150 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

const word = (page: Page) => page.getByTestId("word");
const controls = (page: Page) => page.getByTestId("controls");
const modeButton = (page: Page, name: string) =>
	page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name, exact: true });

async function start(page: Page) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(word(page)).toHaveText(/\S/);
	await page.getByRole("button", { name: "Play", exact: true }).click();
}

async function pause(page: Page) {
	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
}

/** Only the reading surface is on screen: no header, controls or mode switch. */
async function expectFocused(page: Page) {
	await expect(page.locator("html")).toHaveAttribute("data-focus", "on");
	await expect(page.locator("header")).toBeHidden();
	await expect(controls(page)).toBeHidden();
	await expect(page.getByRole("group", { name: "Reading Mode" })).toBeHidden();
	await expect(page.getByTestId("wpm")).toBeHidden();
	await expect(page.getByRole("group", { name: "Speed Zones" })).toBeHidden();
	await expect(page.locator("footer")).toBeHidden();
	await expect(page.getByTestId("listen-settings")).toBeHidden();
	await expect(page.getByRole("button", { name: /Back one/ })).toHaveCount(0);
}

/** The sentence number of the word on screen: "s12b" is 12. */
async function sentence(page: Page) {
	return Number((await word(page).textContent())?.match(/^s(\d+)/)?.[1]);
}

async function expectChrome(page: Page) {
	await expect(page.locator("html")).not.toHaveAttribute("data-focus", "on");
	// A phone's reader has no site header.
	if ((page.viewportSize()?.width ?? 0) > 860)
		await expect(page.locator("header")).toBeVisible();
	await expect(controls(page)).toBeVisible();
	await expect(page.getByRole("group", { name: "Reading Mode" })).toBeVisible();
}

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

test.describe("focus state", () => {
	for (const [width, height] of [
		[1440, 900],
		[1024, 768],
		[390, 844],
	] as const) {
		test(`F keeps the word centred while playing and paused at ${width}px`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height });
			await page.emulateMedia({ reducedMotion: "reduce" });
			await start(page);
			await pause(page);
			const panel = await settings(page, "Paused view");
			await panel.getByRole("radio", { name: "The word" }).check();
			await page.keyboard.press("Escape");
			await expect(panel).toBeHidden();
			await page.evaluate(() => document.fonts.ready);
			// Closing the sidebar changes the space available to the reader. Wait for
			// the word's box to be stable before taking the baseline for F.
			await word(page).scrollIntoViewIfNeeded();
			const centre = () =>
				word(page).evaluate((el) => {
					const box = el.getBoundingClientRect();
					return box.y + box.height / 2;
				});
			for (const state of ["paused", "playing"]) {
				if (state === "playing")
					await page.getByRole("button", { name: "Play", exact: true }).click();
				await expect(word(page)).toBeVisible();
				const before = await centre();
				await page.keyboard.press("f");
				await expectFocused(page);
				expect(Math.abs((await centre()) - before), state).toBeLessThanOrEqual(
					1,
				);
				await page.keyboard.press("Escape");
				await expectChrome(page);
			}
		});
	}

	for (const mode of ["Pacer", "Listen"]) {
		test(`${mode} keeps its top edge and fills the screen below it`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 390, height: 844 });
			await start(page);
			await pause(page);
			await modeButton(page, mode).click();
			const surface = page.getByTestId(mode.toLowerCase());
			const edges = () =>
				surface.evaluate((el) => {
					const box = el.getBoundingClientRect();
					return { top: box.top, bottom: box.bottom };
				});
			await expect(surface).toBeVisible();
			const before = await edges();
			await page.keyboard.press("f");
			await expectFocused(page);
			await expect
				.poll(async () => (await edges()).bottom)
				.toBeGreaterThan(780);
			expect(Math.abs((await edges()).top - before.top)).toBeLessThanOrEqual(1);
			await page.keyboard.press("Escape");
			await expectChrome(page);
			await expect.poll(edges).toEqual(before);
		});
	}

	test("the button, F and Escape enter and leave it; only the word stays", async ({
		page,
	}) => {
		await start(page);
		await pause(page);

		await page.getByRole("button", { name: "Focus", exact: true }).click();
		await expectFocused(page);
		await expect(word(page)).toBeVisible();

		await page.keyboard.press("Escape");
		await expectChrome(page);

		await page.keyboard.press("f");
		await expectFocused(page);
		await page.keyboard.press("F");
		await expectChrome(page);
	});

	test("Pause and a tap bring the controls back; a tap does not pause", async ({
		page,
	}) => {
		await start(page);
		await page.keyboard.press("f");
		await expectFocused(page);
		await page.keyboard.press(" ");
		await expectChrome(page);
		await expect(page.getByRole("button", { name: "Play" })).toBeVisible();

		await page.keyboard.press(" ");
		await page.keyboard.press("f");
		await expectFocused(page);
		await page.mouse.click(10, 10);
		await expectChrome(page);
		await expect(
			page.getByRole("button", { name: "Pause", exact: true }),
		).toBeVisible();
	});

	test("Play enters it when the reader turns that on, and the choice is remembered", async ({
		page,
	}) => {
		await start(page);
		await pause(page);
		const choice = page.getByRole("checkbox", {
			name: "Focus when I press Play",
		});
		await settings(page, "Reading features");
		await expect(choice).not.toBeChecked();
		await choice.check();
		await page.keyboard.press("Escape");

		await page.getByRole("button", { name: "Play" }).click();
		await expectFocused(page);
		await page.keyboard.press(" ");
		await expectChrome(page);

		// The same in Pacer, whose view starts the Engine itself. Listen plays only with a
		// browser voice, which headless Chromium lacks; it goes through the same Play hook.
		for (const mode of ["Pacer", "Ticker"]) {
			await modeButton(page, mode).click();
			await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
			await page.getByRole("button", { name: "Play" }).click();
			await expectFocused(page);
			await page.keyboard.press(" ");
			await expectChrome(page);
		}
		await modeButton(page, "RSVP").click();
		await expect(page.getByRole("button", { name: "Play" })).toBeVisible();

		// A reload reopens the text paused, and Play goes straight into focus.
		await page.reload();
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expectFocused(page);
		await page.keyboard.press("Escape");
		await settings(page, "Reading features");
		await expect(choice).toBeChecked();

		await choice.uncheck();
		await page.keyboard.press("Escape");
		await pause(page);
		await page.getByRole("button", { name: "Play" }).click();
		await expectChrome(page);
	});

	for (const width of [320, 390, 1440]) {
		test(`no page scroll in focus at ${width}px, in every Reading Mode`, async ({
			page,
		}) => {
			await page.setViewportSize({
				width,
				height: width < 800 ? 640 : 900,
			});
			await start(page);
			await pause(page);
			// Paused, RSVP shows the running text; in focus, the word.
			const surfaces = [
				["RSVP", page.getByTestId("paused-text"), word(page)],
				["Pacer", page.getByTestId("pacer"), page.getByTestId("pacer")],
				["Ticker", page.getByTestId("ticker"), page.getByTestId("ticker")],
				["Listen", page.getByTestId("listen"), page.getByTestId("listen")],
			] as const;
			for (const [mode, paused, surface] of surfaces) {
				await modeButton(page, mode).click();
				await expect(paused).toBeVisible();
				await page.keyboard.press("f");
				await expectFocused(page);
				await expect(surface).toBeInViewport({ ratio: 1 });
				expect(await pageScroll(page), mode).toEqual({ down: 0, across: 0 });
				await page.keyboard.press("Escape");
				await expectChrome(page);
			}
		});
	}

	test("entering or leaving focus never moves the Position", async ({
		page,
	}) => {
		await start(page);
		await expect(word(page)).toHaveText(/^s[3-9]/, { timeout: 5000 });
		await pause(page);
		const held = await word(page).textContent();

		await page.keyboard.press("f");
		await expectFocused(page);
		await expect(word(page)).toHaveText(held ?? "");
		await page.keyboard.press("Escape");
		await expectChrome(page);
		await expect(word(page)).toHaveText(held ?? "");

		// The Pacer page grows down the screen in focus; what it marks stays the same.
		// Listen shows the same page under its own name.
		for (const [mode, id] of [
			["Pacer", "pacer"],
			["Ticker", "ticker"],
			["Listen", "listen"],
		]) {
			await modeButton(page, mode).click();
			const now = page.getByTestId(id).locator('[data-state="now"]');
			await expect(now.first()).toBeVisible();
			const marked = (await now.allTextContents()).join(" ");
			await page.keyboard.press("f");
			await expectFocused(page);
			expect((await now.allTextContents()).join(" ")).toBe(marked);
			await page.mouse.click(10, 10);
			await expectChrome(page);
			expect((await now.allTextContents()).join(" ")).toBe(marked);
		}

		// Back in RSVP after all of that, the word is the one it was paused on.
		await modeButton(page, "RSVP").click();
		await expect(word(page)).toHaveText(held ?? "");
	});

	test("entering focus while reading carries on from the same place", async ({
		page,
	}) => {
		await start(page);
		await expect(word(page)).toHaveText(/^s[3-9]/, { timeout: 5000 });
		const before = await sentence(page);
		await page.keyboard.press("f");
		await expectFocused(page);
		await page.keyboard.press(" ");
		await expectChrome(page);
		// Reading went on from where it was: never back to the start, never far ahead.
		const after = await sentence(page);
		expect(after).toBeGreaterThanOrEqual(before);
		expect(after - before).toBeLessThan(5);
	});

	for (const mode of ["RSVP", "Pacer", "Ticker", "Listen"]) {
		test(`keyboard and screen-reader users can leave it and reach every control, in ${mode}`, async ({
			page,
		}) => {
			await start(page);
			await pause(page);
			await modeButton(page, mode).click();
			await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
			await page.keyboard.press("f");
			await expectFocused(page);
			await expect(
				page.getByRole("status").filter({ hasText: /Escape/ }),
			).toHaveText(/Only the words are on screen/);

			const leave = page.getByRole("button", { name: "Show the controls" });
			// Tab past the skip link to the one control left; it shows once it has focus.
			for (let i = 0; i < 3; i++) {
				await page.keyboard.press("Tab");
				if (await leave.evaluate((el) => el === document.activeElement)) break;
			}
			await expect(leave).toBeFocused();
			await expect(leave).toBeInViewport();
			expect(
				await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa"])
					.analyze(),
			).toHaveProperty("violations", []);

			await page.keyboard.press("Enter");
			await expectChrome(page);
			await expect(page.getByRole("button", { name: "Play" })).toBeFocused();

			// Every control is back and in the tab order again.
			const back = [
				page.getByRole("button", { name: "Settings", exact: true }),
				page.getByRole("button", { name: "Focus", exact: true }),
				modeButton(page, mode),
			];
			if (mode === "Listen") {
				back.push(
					page.getByTestId("listen-settings").getByRole("button").first(),
				);
			}
			for (const control of back) {
				await expect(control).toBeVisible();
				await control.focus();
				await expect(control).toBeFocused();
			}
		});
	}
});

test("moving the pointer brings the whole chrome back, and it steps out again", async ({
	page,
}) => {
	// The chrome hides by opacity, which Playwright still calls visible, so the signals are the
	// root marker and the computed opacity rather than toBeHidden().
	const headerOpacity = () =>
		page.locator("header").evaluate((node) => getComputedStyle(node).opacity);
	await start(page);
	await expect(page.locator("html")).toHaveAttribute(
		"data-reading",
		"playing",
		{
			timeout: 8000,
		},
	);
	await expect.poll(headerOpacity, { timeout: 8000 }).toBe("0");

	// One pointer movement reveals every control at once, not one under the cursor at a time.
	await page.mouse.move(360, 240);
	await page.mouse.move(372, 248);
	await expect(page.locator("html")).not.toHaveAttribute(
		"data-reading",
		"playing",
	);
	await expect.poll(headerOpacity).toBe("1");
	await expect(controls(page)).toBeVisible();
	await expect(page.getByTestId("wpm")).toBeVisible();

	// It steps out again once the pointer stops (the reader wakes for 2.5 s).
	await expect(page.locator("html")).toHaveAttribute(
		"data-reading",
		"playing",
		{
			timeout: 8000,
		},
	);
	await expect.poll(headerOpacity, { timeout: 8000 }).toBe("0");
});
