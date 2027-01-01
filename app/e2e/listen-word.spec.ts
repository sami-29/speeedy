import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { cancels, type StubConfig, spoken, stubSpeech } from "./speech-stub.ts";
import { tapWord } from "./tap-word.ts";
import { chooseTheme } from "./theme.ts";

// Listen's One-word view: the word the voice says, alone on RSVP's stage. The fake voice
// (speech-stub.ts) speaks on a timer and reports each word, or only sentences.

// Fifty sentences of three words: "s7a s7b s7c."
const SENTENCES = Array.from(
	{ length: 50 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

/** Poll often enough to see each word the fake voice says. */
const FAST = { intervals: [25] };

const pane = (page: Page) => page.getByTestId("listen");
const stageWord = (page: Page) => page.getByTestId("listen-word");
const now = (page: Page) => pane(page).locator('[data-state="now"]');
const nowText = async (page: Page) =>
	(await now(page).allTextContents()).join("");
const fullText = (page: Page) =>
	page.getByRole("button", { name: "Full text", exact: true });
const oneWord = (page: Page) =>
	page.getByRole("button", { name: "One word", exact: true });
const play = (page: Page) =>
	page.getByRole("button", { name: "Play", exact: true });
const pause = (page: Page) =>
	page.getByRole("button", { name: "Pause", exact: true });

/** Pasted text, opened in Listen at its start, paused: nothing said yet. */
async function openListen(
	page: Page,
	config: Partial<StubConfig> = {},
	text = SENTENCES,
) {
	await stubSpeech(page, config);
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name: "Listen" })
		.click();
	await expect(pane(page)).toBeVisible();
}

test("Listen opens in full text, and the One word choice is kept on this device", async ({
	page,
}) => {
	await openListen(page);
	await expect(fullText(page)).toHaveAttribute("aria-pressed", "true");
	await oneWord(page).click();
	await expect(oneWord(page)).toHaveAttribute("aria-pressed", "true");
	await expect(pane(page)).toBeHidden();
	await expect(stageWord(page)).toHaveText("s1a");
	// Changing view keeps the place and says nothing.
	await page.waitForTimeout(300);
	expect(await spoken(page)).toEqual([]);
	// Kept with Listen's own preferences, which Sync never reads.
	const kept = await page.evaluate(() =>
		JSON.parse(localStorage.getItem("speeedy.listen") ?? "{}"),
	);
	expect(kept.view).toBe("word");
	// A ?mode=listen link opens the view last used.
	await page.goto("/reader?mode=listen");
	await expect(stageWord(page)).toHaveText(/^s\d+a$/);
	await expect(pane(page)).toBeHidden();
	await fullText(page).click();
	await expect(pane(page)).toBeVisible();
});

test("the word on the stage is the word the voice is on, as the voice reports it", async ({
	page,
}) => {
	await openListen(page, { msPerWord: 600 });
	await oneWord(page).click();
	await play(page).click();
	await expect.poll(() => stageWord(page).textContent(), FAST).toBe("s1a");
	await expect.poll(() => stageWord(page).textContent(), FAST).toBe("s1b");
	await expect.poll(() => stageWord(page).textContent(), FAST).toBe("s1c.");
	await expect.poll(() => stageWord(page).textContent(), FAST).toBe("s2a");
	// The voice speed shows in place of a WPM.
	await expect(page.getByTestId("voice-rate")).toHaveText("1.0×");
	await expect(page.getByRole("slider", { name: /WPM|speed/i })).toHaveCount(0);
});

test("switching view while the voice speaks never stops, restarts or skips it", async ({
	page,
}) => {
	await openListen(page, { msPerWord: 700 });
	await play(page).click();
	await expect
		.poll(() => nowText(page), { timeout: 10_000, intervals: [30] })
		.toBe("s1b");
	const said = (await spoken(page)).length;
	const stopped = await cancels(page);
	await oneWord(page).click();
	await expect(stageWord(page)).toHaveText(/^s1[bc]\.?$/);
	await expect(pause(page)).toBeVisible();
	await fullText(page).click();
	await expect(now(page)).toHaveText(/^s1[bc]\.?$/);
	await oneWord(page).click();
	// The same sentence carries on to the next one: nothing was cancelled or said again.
	await expect
		.poll(() => stageWord(page).textContent(), { ...FAST, timeout: 10_000 })
		.toBe("s2a");
	expect(await cancels(page)).toBe(stopped);
	const after = await spoken(page);
	expect(after.slice(0, said).map((entry) => entry.text)).toEqual([
		"s1a s1b s1c.",
	]);
	expect(after[said]?.text).toBe("s2a s2b s2c.");
});

test("with a voice that reports only sentences, the word holds at the sentence's start until the full text takes over", async ({
	page,
}) => {
	await openListen(page, { boundaries: false, msPerWord: 400 });
	await oneWord(page).click();
	await play(page).click();
	const seen: string[] = [];
	await expect
		.poll(
			async () => {
				if (await pane(page).isVisible()) return true;
				// Read without waiting: the word goes once the full text takes over, which can
				// happen between the two checks, and textContent would wait for it to come back.
				const [text = ""] = await stageWord(page).allTextContents();
				if (text && seen.at(-1) !== text) seen.push(text);
				return false;
			},
			{ timeout: 10_000, intervals: [40] },
		)
		.toBe(true);
	// It never moved on its own inside the sentence: no word was guessed.
	expect(seen).toEqual(["s1a"]);
});

test("paused, the One-word view shows the paused view chosen for RSVP", async ({
	page,
}) => {
	await page.addInitScript(() => {
		localStorage.setItem(
			"speeedy.reader",
			JSON.stringify({ pauseView: "context", countdown: false }),
		);
	});
	await openListen(page, { msPerWord: 500 });
	await oneWord(page).click();
	await play(page).click();
	await expect
		.poll(() => stageWord(page).textContent(), { ...FAST, timeout: 10_000 })
		.toBe("s1b");
	await pause(page).click();
	await expect(page.getByTestId("paused-sentence")).toHaveText("s1a s1b s1c.");
	await expect(page.getByTestId("paused-sentence").locator("mark")).toHaveText(
		/^s1[bc]\.?$/,
	);
});

test("paused in the full text, a tap goes to the start of the sentence, as in RSVP", async ({
	page,
}) => {
	await page.addInitScript(() => {
		localStorage.setItem(
			"speeedy.reader",
			JSON.stringify({ pauseView: "fulltext", countdown: false }),
		);
	});
	await openListen(page, { msPerWord: 400 });
	await oneWord(page).click();
	await play(page).click();
	await expect
		.poll(() => stageWord(page).textContent(), { ...FAST, timeout: 10_000 })
		.toBe("s1b");
	await pause(page).click();
	await expect(pane(page)).toBeVisible();
	await expect(pane(page)).toHaveAttribute("data-seekable", "sentence");
	await tapWord(page, pane(page), "s4b");
	await play(page).click();
	await expect
		.poll(async () => (await spoken(page)).at(-1)?.text)
		.toBe("s4a s4b s4c.");
	await expect(stageWord(page)).toBeVisible();
});

test("Listen's own full text still takes a tap to the word", async ({
	page,
}) => {
	await openListen(page);
	await expect(pane(page)).toHaveAttribute("data-seekable", "word");
	await tapWord(page, pane(page), "s4b");
	await play(page).click();
	await expect
		.poll(async () => (await spoken(page)).at(-1)?.text)
		.toBe("s4b s4c.");
});

test("after a long pause, Play and the headset start the One-word view at the sentence", async ({
	page,
}) => {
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
	await page.clock.install();
	await openListen(page);
	await page.waitForFunction(() => "pressPlay" in window);
	let at = (await page.evaluate(() => Date.now())) + 1_000;
	/** Stop part-way through a sentence, then let more than 30 seconds pass. */
	const stopAt = async (target: string) => {
		await fullText(page).click();
		await tapWord(page, pane(page), target);
		await oneWord(page).click();
		await expect(stageWord(page)).toHaveText(target);
		await page.clock.pauseAt(at);
		await play(page).click();
		await pause(page).click();
		expect((await spoken(page)).at(-1)?.text).toMatch(new RegExp(`^${target}`));
		at += 31_000;
		await page.clock.pauseAt(at);
		at += 1_000;
	};

	await stopAt("s5b");
	await page.evaluate(() =>
		(window as unknown as { pressPlay: () => void }).pressPlay(),
	);
	await expect(pause(page)).toBeVisible();
	expect((await spoken(page)).at(-1)?.text).toBe("s5a s5b s5c.");
	await expect(stageWord(page)).toHaveText("s5a");
	await pause(page).click();

	await stopAt("s7b");
	await play(page).click();
	await expect(pause(page)).toBeVisible();
	expect((await spoken(page)).at(-1)?.text).toBe("s7a s7b s7c.");
	await expect(stageWord(page)).toHaveText("s7a");
});

test("the spoken word sits in no live region and is not hidden from a screen reader", async ({
	page,
}) => {
	await openListen(page, { msPerWord: 300 });
	await oneWord(page).click();
	await play(page).click();
	await expect.poll(() => stageWord(page).textContent(), FAST).toBe("s1b");
	const live = await stageWord(page).evaluate((word) => ({
		live: Boolean(word.closest("[aria-live], [role='status'], [role='alert']")),
		hidden: Boolean(word.closest("[aria-hidden='true']")),
	}));
	expect(live).toEqual({ live: false, hidden: false });
});

test("Settings show what draws the word only while One word is chosen", async ({
	page,
}) => {
	await openListen(page);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const panel = page.getByTestId("settings-panel");
	await expect(panel).toBeVisible();
	await expect(
		panel.getByRole("heading", { name: /^Paused view/ }),
	).toHaveCount(0);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	await oneWord(page).click();
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	await expect(
		panel.getByRole("heading", { name: /^Paused view/ }),
	).toHaveCount(1);
	await expect(panel.getByText("Words per flash")).toHaveCount(0);
});

test("words appear without a fade, with reduced motion too", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.addInitScript(() => {
		const seen = { flashes: 0 };
		Object.assign(window, { seen });
		window.addEventListener("animationstart", (event) => {
			if ((event.target as HTMLElement).matches('[data-testid="listen-word"]'))
				seen.flashes++;
		});
	});
	await openListen(page, { msPerWord: 300 });
	await oneWord(page).click();
	await play(page).click();
	await expect
		.poll(() => stageWord(page).textContent(), { ...FAST, timeout: 10_000 })
		.toBe("s2a");
	expect(
		await page.evaluate(
			() => (window as unknown as { seen: { flashes: number } }).seen.flashes,
		),
	).toBe(0);
	await expect(stageWord(page)).not.toHaveAttribute("data-flash", /./);
});

test("a right-to-left word shows as the text has it", async ({ page }) => {
	await openListen(page, { msPerWord: 400 }, "שלום עולם. זה טקסט קצר.");
	await oneWord(page).click();
	await expect(stageWord(page)).toHaveText("שלום");
	await expect(stageWord(page)).toHaveAttribute("data-rtl", "");
	await play(page).click();
	await expect.poll(() => stageWord(page).textContent(), FAST).toBe("עולם.");
});

const SIZES = [
	{ name: "320px", width: 320, height: 640 },
	{ name: "390px", width: 390, height: 844 },
	{ name: "1280px", width: 1280, height: 800 },
	{ name: "a phone held sideways", width: 844, height: 390 },
];

for (const size of SIZES) {
	for (const scheme of ["Light", "Dark"] as const) {
		test(`the word and the controls fit at ${size.name} in ${scheme.toLowerCase()}, and axe passes`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: size.width, height: size.height });
			await openListen(page, { msPerWord: 400 });
			if (scheme === "Dark") await chooseTheme(page, { appearance: "Dark" });
			await oneWord(page).click();
			await page.evaluate(() => document.fonts.ready);
			await expect(stageWord(page)).toHaveText("s1a");
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
			await expectFits(page);
			await shot(
				page,
				`one-word-${size.width}x${size.height}-${scheme.toLowerCase()}`,
			);
		});
	}
}

test("the word and the controls fit at 200% text on a phone", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await openListen(page);
	await oneWord(page).click();
	await page.evaluate(() => {
		document.documentElement.style.fontSize = "200%";
	});
	await expect(stageWord(page)).toHaveText("s1a");
	await expectFits(page);
	await shot(page, "one-word-390-200pc");
});

/** A screenshot to look at, when SHOTS names a folder for them. */
async function shot(page: Page, name: string) {
	const folder = process.env.SHOTS;
	if (folder) await page.screenshot({ path: `${folder}/${name}.png` });
}

/** Nothing of the view runs off the screen, and the word never sits under the controls. */
async function expectFits(page: Page) {
	const fit = await page.evaluate(() => {
		const word = document
			.querySelector('[data-testid="listen-word"] .pivot')
			?.getBoundingClientRect();
		const controls = document
			.querySelector('[data-testid="listen-settings"]')
			?.getBoundingClientRect();
		const view = document
			.querySelector('[data-testid="listen-view-word"]')
			?.getBoundingClientRect();
		if (!word || !controls || !view) return null;
		const apart =
			word.bottom <= controls.top + 1 ||
			word.right <= controls.left + 1 ||
			word.left >= controls.right - 1;
		const stage = document
			.querySelector('[data-testid="listen-stage"]')
			?.getBoundingClientRect();
		// The view's own parts. The Reading Mode switch above them is not part of it.
		return {
			page:
				(stage?.right ?? 0) <= window.innerWidth &&
				controls.right <= window.innerWidth,
			apart,
			word: word.left >= 0 && word.right <= window.innerWidth,
			// Seen, not clipped by a squeezed row or covered by a bar.
			switch:
				view.height >= 44 &&
				view.right <= window.innerWidth &&
				Boolean(
					document
						.elementFromPoint(view.x + view.width / 2, view.y + view.height / 2)
						?.closest('[data-testid="listen-view-word"]'),
				),
		};
	});
	expect(fit).toEqual({ page: true, apart: true, word: true, switch: true });
}
