import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { type StubConfig, spoken, stubSpeech } from "./speech-stub.ts";
import { tapWord } from "./tap-word.ts";
import { chooseTheme } from "./theme.ts";

// The Voice button: one press takes an RSVP reader to Listen's One-word view at the same
// place, paused, and one press in the same spot takes them back. The fake voice
// (speech-stub.ts) speaks on a timer and reports each word, or only sentences.

// Sixty words and no sentence end, so three words a flash makes Frames "w1 w2 w3", "w4 w5 w6".
const WORDS = Array.from({ length: 60 }, (_, i) => `w${i + 1}`).join(" ");
const SENTENCES = Array.from(
	{ length: 50 },
	(_, i) => `This is line ${i + 1} of the story.`,
).join(" ");
const LONG = `a1 a2 a3. b1 b2 b3 b4 b5 b6 b7 b8 b9 b10 b11 b12. c1 c2 c3. ${WORDS}.`;

const NOTE =
	"This voice doesn't tell Speeedy which word it's on, so the full text is shown.";

const rsvpWord = (page: Page) => page.getByTestId("word");
const stageWord = (page: Page) => page.getByTestId("listen-word");
const pane = (page: Page) => page.getByTestId("listen");
const voiceButton = (page: Page) =>
	page.getByRole("button", { name: "Voice", exact: true });
const backButton = (page: Page) =>
	page.getByRole("button", { name: "Back to RSVP", exact: true });
const switchButton = (page: Page) => page.getByTestId("voice-switch");
const play = (page: Page) =>
	page.getByRole("button", { name: "Play", exact: true });
const pause = (page: Page) =>
	page.getByRole("button", { name: "Pause", exact: true });
const oneWord = (page: Page) =>
	page.getByRole("button", { name: "One word", exact: true });
const modeButton = (page: Page, name: string) =>
	page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name, exact: true });

/** Pasted text, opened in RSVP at its start, paused. */
async function openRsvp(
	page: Page,
	{
		speech = {},
		text = WORDS,
		settings = {},
	}: {
		speech?: Partial<StubConfig>;
		text?: string;
		settings?: Record<string, unknown>;
	} = {},
) {
	await stubSpeech(page, speech);
	await page.addInitScript(
		(saved) => localStorage.setItem("speeedy.reader", JSON.stringify(saved)),
		settings,
	);
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(rsvpWord(page)).toHaveText(/\S/);
	await expect(modeButton(page, "RSVP")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
}

/** Play RSVP for a moment and pause past the first few Frames: the word on show. */
async function readOn(page: Page): Promise<string> {
	await play(page).click();
	await expect
		.poll(() => rsvpWord(page).textContent(), { intervals: [50] })
		.toMatch(/w(1[0-9]|[4-9])\b/);
	await pause(page).click();
	return ((await rsvpWord(page).textContent()) ?? "").trim();
}

test("Voice opens the One-word view at the first word of the flash, says nothing, and goes back to the same place", async ({
	page,
}) => {
	await openRsvp(page, { settings: { chunkSize: 3 } });
	const flash = await readOn(page);
	expect(flash.split(/\s+/)).toHaveLength(3);
	const first = flash.split(/\s+/)[0];

	await voiceButton(page).click();
	await expect(modeButton(page, "Listen")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(stageWord(page)).toHaveText(first ?? "");
	await expect(oneWord(page)).toHaveAttribute("aria-pressed", "true");
	await expect(play(page)).toBeVisible();
	// The button is now the way back, and the keyboard is still on it.
	await expect(backButton(page)).toBeFocused();
	await page.waitForTimeout(400);
	expect(await spoken(page)).toEqual([]);
	// The view is kept with Listen's preferences on this device.
	const kept = await page.evaluate(() =>
		JSON.parse(localStorage.getItem("speeedy.listen") ?? "{}"),
	);
	expect(kept.view).toBe("word");
	// The reader chose the mode: it is kept too.
	expect(
		await page.evaluate(() => localStorage.getItem("speeedy.reader.mode")),
	).toContain("listen");

	// A round trip without playing comes back to exactly the same flash.
	await page.keyboard.press("Enter");
	await expect(modeButton(page, "RSVP")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(rsvpWord(page)).toHaveText(flash);
	await expect(voiceButton(page)).toBeFocused();
	await expect(play(page)).toBeVisible();
});

test("with this device's storage full, Voice still opens the One-word view", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const setItem = Storage.prototype.setItem;
		Storage.prototype.setItem = function (key: string, value: string) {
			if (key === "speeedy.listen")
				throw new DOMException("full", "QuotaExceededError");
			setItem.call(this, key, value);
		};
	});
	await openRsvp(page, { text: SENTENCES });
	await voiceButton(page).click();
	await expect(stageWord(page)).toHaveText("This");
	await expect(oneWord(page)).toHaveAttribute("aria-pressed", "true");
});

test("turning the phone with the keyboard on Voice keeps it on Voice", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 740 });
	await openRsvp(page, { text: SENTENCES });
	await voiceButton(page).focus();
	await page.setViewportSize({ width: 740, height: 360 });
	await expect(
		page.locator('[data-testid="voice-switch"]:visible'),
	).toBeFocused();
	await page.setViewportSize({ width: 360, height: 740 });
	await expect(
		page.locator('[data-testid="voice-switch"]:visible'),
	).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(stageWord(page)).toHaveText("This");
});

test("Back to RSVP while the voice speaks pauses at the word the voice reached", async ({
	page,
}) => {
	await openRsvp(page, { speech: { msPerWord: 300 } });
	await voiceButton(page).click();
	await play(page).click();
	await expect
		.poll(() => stageWord(page).textContent(), { intervals: [25] })
		.toBe("w3");
	await backButton(page).click();
	await expect(modeButton(page, "RSVP")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const reached = ((await rsvpWord(page).textContent()) ?? "").trim();
	expect(["w3", "w4"]).toContain(reached);
	// It stays paused: no word flashes on.
	await expect(play(page)).toBeVisible();
	await page.waitForTimeout(500);
	await expect(rsvpWord(page)).toHaveText(reached);
	await expect(voiceButton(page)).toBeVisible();
});

test("Voice while RSVP plays pauses first, and nothing speaks", async ({
	page,
}) => {
	await openRsvp(page);
	await play(page).click();
	await expect
		.poll(() => rsvpWord(page).textContent(), { intervals: [50] })
		.toMatch(/w([3-9]|1\d)\b/);
	await voiceButton(page).click();
	await expect(stageWord(page)).toHaveText(/^w\d+$/);
	await expect(play(page)).toBeVisible();
	await page.waitForTimeout(400);
	expect(await spoken(page)).toEqual([]);
});

test("Voice while RSVP counts in cancels the count, and nothing speaks", async ({
	page,
}) => {
	await openRsvp(page, { settings: { countdown: true } });
	await play(page).click();
	await expect(
		page.getByRole("button", { name: "Cancel", exact: true }),
	).toBeVisible();
	await voiceButton(page).click();
	await expect(stageWord(page)).toHaveText("w1");
	await page.waitForTimeout(1_500);
	await expect(play(page)).toBeVisible();
	expect(await spoken(page)).toEqual([]);
});

test("changing mode is not the reader moving: after a long pause Play still goes back to the sentence", async ({
	page,
}) => {
	await page.clock.install();
	await openRsvp(page, { text: LONG });
	await modeButton(page, "Pacer").click();
	const pacer = page.getByTestId("pacer");
	await tapWord(page, pacer, "b7");
	const now = await page.evaluate(() => Date.now());
	await page.clock.pauseAt(now + 1_000);
	await play(page).click();
	await pause(page).click();
	await modeButton(page, "RSVP").click();
	await expect(rsvpWord(page)).toHaveText("b7");
	await voiceButton(page).click();
	await expect(stageWord(page)).toHaveText("b7");
	await page.clock.pauseAt(now + 1_000 + 31_000);
	await play(page).click();
	await expect(stageWord(page)).toHaveText("b1");
});

test("a voice known to report only sentences opens the full text with the note", async ({
	page,
}) => {
	await page.addInitScript(() =>
		localStorage.setItem(
			"speeedy.listen.sentence-only",
			JSON.stringify(["local-en-us"]),
		),
	);
	await openRsvp(page, { speech: { boundaries: false }, text: SENTENCES });
	await voiceButton(page).click();
	await expect(pane(page)).toBeVisible();
	await expect(page.getByTestId("listen-sentence-only")).toHaveText(NOTE);
	await backButton(page).click();
	await expect(rsvpWord(page)).toBeVisible();
});

test("in a browser that cannot speak, Voice shows Listen's notice and the way back", async ({
	page,
}) => {
	await openRsvp(page, { speech: { missing: true } });
	await voiceButton(page).click();
	await expect(page.getByTestId("listen-problem")).toHaveText(
		"This browser cannot read aloud. RSVP, Pacer and Ticker still work.",
	);
	await backButton(page).click();
	await expect(modeButton(page, "RSVP")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(rsvpWord(page)).toHaveText("w1");
});

test("Back to RSVP shows in Listen in both views; Pacer and Ticker have neither", async ({
	page,
}) => {
	await openRsvp(page);
	await modeButton(page, "Listen").click();
	await expect(pane(page)).toBeVisible();
	await expect(backButton(page)).toBeVisible();
	await oneWord(page).click();
	await expect(backButton(page)).toBeVisible();
	for (const mode of ["Pacer", "Ticker"]) {
		await modeButton(page, mode).click();
		await expect(switchButton(page)).toHaveCount(0);
	}
});

test("the Command Palette has the same action, in the same words, each way", async ({
	page,
}) => {
	await openRsvp(page);
	const dialog = page.getByRole("dialog", { name: "Command palette" });
	await page.keyboard.press("/");
	await expect(dialog).toBeVisible();
	await page.keyboard.type("voice");
	await expect(dialog.getByRole("option").first()).toContainText("Voice");
	await page.keyboard.press("Enter");
	await expect(stageWord(page)).toHaveText("w1");
	await expect(oneWord(page)).toHaveAttribute("aria-pressed", "true");

	await page.keyboard.press("/");
	await page.keyboard.type("back to rsvp");
	await expect(dialog.getByRole("option").first()).toContainText(
		"Back to RSVP",
	);
	await page.keyboard.press("Enter");
	await expect(modeButton(page, "RSVP")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(rsvpWord(page)).toHaveText("w1");
});

const SIZES = [
	{ width: 320, height: 640 },
	{ width: 360, height: 740 },
	{ width: 390, height: 844 },
	{ width: 667, height: 375 },
	{ width: 844, height: 390 },
	{ width: 1280, height: 800 },
] as const;

/** Where the Voice button sits, and whether any control under the word covers another. */
async function measure(page: Page) {
	// The page slides up a little as it comes in.
	await page
		.locator("main")
		.evaluate((main) =>
			Promise.all(main.getAnimations().map((each) => each.finished)),
		);
	return page.evaluate(() => {
		const button = [
			...document.querySelectorAll<HTMLElement>('[data-testid="voice-switch"]'),
		].find((node) => node.offsetParent !== null);
		const box = button?.getBoundingClientRect();
		const controls = document.querySelector("[data-stage]");
		const hits: string[] = [];
		const all = [
			...(controls?.querySelectorAll<HTMLElement>(
				"button, a, select, [role='slider']",
			) ?? []),
		].filter((node) => {
			const style = getComputedStyle(node);
			const rect = node.getBoundingClientRect();
			return style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
		});
		// A tooltip hangs out of its button on purpose: leave it out of the measure.
		for (const tip of document.querySelectorAll<HTMLElement>(".tooltip"))
			tip.style.display = "none";
		const name = (node: Element) =>
			(node.getAttribute("aria-label") ?? node.textContent ?? "").trim();
		for (const [i, a] of all.entries()) {
			const ra = a.getBoundingClientRect();
			// The words stay inside their button.
			if (a.scrollWidth > a.clientWidth + 1) hits.push(`${name(a)} spills`);
			if (ra.right > window.innerWidth + 1 || ra.left < -1)
				hits.push(`${name(a)} off screen`);
			for (const b of all.slice(i + 1)) {
				if (a.contains(b) || b.contains(a)) continue;
				const rb = b.getBoundingClientRect();
				const overlap =
					Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left) > 1 &&
					Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) > 1;
				if (overlap) hits.push(`${name(a)} covers ${name(b)}`);
			}
		}
		for (const tip of document.querySelectorAll<HTMLElement>(".tooltip"))
			tip.style.display = "";
		// The stage scrolls only when the text is too large for the screen.
		const stage = document.querySelector<HTMLElement>("[data-stage]");
		const scrolls = stage ? stage.scrollHeight > stage.clientHeight + 1 : false;
		return {
			scrolls,
			box: box && {
				x: Math.round(box.x),
				y: Math.round(box.y),
				width: box.width,
				height: box.height,
			},
			hits,
		};
	});
}

/** A screenshot to look at, when SHOTS names a folder for them. */
async function shot(page: Page, name: string) {
	const folder = process.env.SHOTS;
	if (folder) await page.screenshot({ path: `${folder}/${name}.png` });
}

for (const size of SIZES) {
	test(`at ${size.width}x${size.height} the button holds one spot each way, at 44px or more, covering nothing`, async ({
		page,
	}) => {
		await page.setViewportSize(size);
		await openRsvp(page, { text: SENTENCES });
		const tag = `${size.width}x${size.height}`;
		await shot(page, `rsvp-${tag}-light`);
		const inRsvp = await measure(page);
		await voiceButton(page).click();
		await expect(stageWord(page)).toHaveText("This");
		await shot(page, `listen-${tag}-light`);
		const inListen = await measure(page);
		if (process.env.SHOTS) {
			await chooseTheme(page, { appearance: "Dark" });
			await shot(page, `listen-${tag}-dark`);
			await backButton(page).click();
			await shot(page, `rsvp-${tag}-dark`);
			await voiceButton(page).click();
		}
		expect(inRsvp.hits).toEqual([]);
		expect(inListen.hits).toEqual([]);
		expect([inRsvp.scrolls, inListen.scrolls]).toEqual([false, false]);
		for (const box of [inRsvp.box, inListen.box]) {
			expect(box?.height).toBeGreaterThanOrEqual(44);
			expect(box?.width).toBeGreaterThanOrEqual(44);
		}
		expect(inListen.box?.x).toBe(inRsvp.box?.x);
		for (const back of [true, false]) {
			const goTo = await page
				.getByTestId("controls")
				.getByRole("button", { name: "Go to", exact: true })
				.boundingBox();
			expect(goTo?.width).toBeGreaterThanOrEqual(44);
			if (back) await backButton(page).click();
		}
		expect(
			Math.abs((inListen.box?.y ?? 0) - (inRsvp.box?.y ?? 0)),
		).toBeLessThanOrEqual(1);
		expect(
			(
				await new AxeBuilder({ page })
					.include('[data-testid="controls"]')
					.analyze()
			).violations,
		).toEqual([]);
	});
}

for (const width of [390, 320]) {
	test(`at 200% text on a ${width}px phone nothing in the controls covers another, in RSVP or Listen`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: width === 390 ? 844 : 640 });
		await openRsvp(page, { text: SENTENCES });
		await page.evaluate(() => {
			document.documentElement.style.fontSize = "200%";
		});
		await expect(rsvpWord(page)).toHaveText("This");
		await shot(page, `rsvp-${width}-200pc`);
		const inRsvp = await measure(page);
		await voiceButton(page).click();
		await expect(stageWord(page)).toHaveText("This");
		await shot(page, `listen-${width}-200pc`);
		const inListen = await measure(page);
		await page.locator("[data-stage]").evaluate((stage) => {
			stage.scrollTop = stage.scrollHeight;
		});
		await shot(page, `listen-${width}-200pc-end`);
		const controls = page
			.getByTestId("controls")
			.locator("button:visible, [role='slider']:visible");
		await expect(controls.last()).toBeInViewport({ ratio: 1 });
		expect(inRsvp.hits).toEqual([]);
		expect(inListen.hits).toEqual([]);
	});
}
