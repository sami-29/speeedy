import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { planSnapshot } from "@speeedy/contracts";
import { cancels, type StubConfig, spoken, stubSpeech } from "./speech-stub.ts";
import { chooseTheme } from "./theme.ts";

// A voice that only reports sentences cannot say which word it is on, so Listen's One-word
// view gives way to the full text, says why, and remembers the voice on this device. The
// fake voice (speech-stub.ts) reports each word, or none, per voice.

// Fifty sentences of three words: "s7a s7b s7c."
const SENTENCES = Array.from(
	{ length: 50 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

// English the page can tell is English, so the browser voice is named and the on-device
// voice can be offered: "This is line 7 of the story."
const NUMBERED = Array.from(
	{ length: 50 },
	(_, i) => `This is line ${i + 1} of the story.`,
).join(" ");

const ENGLISH =
	"The quick brown fox jumps over the lazy dog. We will see what happens when the rain stops and the sun comes out again. It is not a long text, but it has enough of the common words to be known by the reader.";

const FRENCH =
	"Le chat est assis sur le tapis et regarde par la fenetre. Il pleut depuis ce matin, et les enfants sont restes a la maison pour jouer avec leurs amis. Nous irons au marche demain si le temps le permet.";

const REMEMBERED = "speeedy.listen.sentence-only";
const NOTE =
	"This voice doesn't tell Speeedy which word it's on, so the full text is shown.";

const pane = (page: Page) => page.getByTestId("listen");
const stageWord = (page: Page) => page.getByTestId("listen-word");
const note = (page: Page) => page.getByTestId("listen-sentence-only");
const offer = (page: Page) => page.getByTestId("listen-use-device");
const fullText = (page: Page) =>
	page.getByRole("button", { name: "Full text", exact: true });
const oneWord = (page: Page) =>
	page.getByRole("button", { name: "One word", exact: true });
const play = (page: Page) =>
	page.getByRole("button", { name: "Play", exact: true });
const pause = (page: Page) =>
	page.getByRole("button", { name: "Pause", exact: true });
const voiceSelect = (page: Page) => page.getByLabel("Voice", { exact: true });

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
	// Listen opens on the view last chosen.
	await expect(page.getByTestId("listen-settings")).toBeVisible();
}

async function openVoices(page: Page) {
	const voice = page.getByRole("button", { name: /^Voice / });
	if ((await voice.getAttribute("aria-expanded")) !== "true")
		await voice.click();
	await expect(voiceSelect(page)).toBeVisible();
}

const stored = (page: Page, key: string) =>
	page.evaluate(
		(name) => JSON.parse(localStorage.getItem(name) ?? "null"),
		key,
	);

/** The sentence numbers the voice was given, in order. */
const sentencesSaid = async (page: Page) =>
	(await spoken(page)).map((job) =>
		Number(/(?:line |\bs)(\d+)/.exec(job.text)?.[1]),
	);

test("a voice that reports words keeps the One-word view, with no note", async ({
	page,
}) => {
	await openListen(page, { msPerWord: 150 });
	await oneWord(page).click();
	await play(page).click();
	await expect
		.poll(() => stageWord(page).textContent(), { timeout: 10_000 })
		.toMatch(/^s[3-9]/);
	await expect(pane(page)).toBeHidden();
	await expect(note(page)).toHaveCount(0);
	expect(await stored(page, REMEMBERED)).toBeNull();
});

test("a voice that reports only sentences gives the full text at the same place, says why once, and carries on", async ({
	page,
}) => {
	await openListen(page, { boundaries: false, msPerWord: 100 }, NUMBERED);
	await oneWord(page).click();
	const before = await cancels(page);
	await play(page).click();
	await expect(pane(page)).toBeVisible();
	await expect(note(page)).toHaveText(NOTE);
	await expect(pane(page)).toHaveAttribute("data-granularity", "sentence");
	// The switch shows what is on the page; the note says why.
	await expect(fullText(page)).toHaveAttribute("aria-pressed", "true");
	await expect(oneWord(page)).toHaveAttribute("aria-pressed", "false");
	// The note is in the status region, and the offer of another voice is not.
	expect(
		await note(page).evaluate((element) => {
			(element as unknown as { first: boolean }).first = true;
			return Boolean(element.closest("[role='status']"));
		}),
	).toBe(true);
	await expect(offer(page)).toHaveText(
		/^Get the on-device voice \(\d+(\.\d)?\sMB\)$/,
	);
	expect(
		await offer(page).evaluate((element) =>
			Boolean(element.closest("[role='status']")),
		),
	).toBe(false);
	// The voice carries on, sentence after sentence, without a cancel, a repeat or a skip.
	await expect
		.poll(async () => (await spoken(page)).length, { timeout: 10_000 })
		.toBeGreaterThanOrEqual(4);
	await expect(pause(page)).toBeVisible();
	expect(await cancels(page)).toBe(before);
	const said = await sentencesSaid(page);
	expect(said).toEqual(said.map((_, i) => i + 1));
	// The same note, never put up again at a new sentence.
	await expect(note(page)).toHaveCount(1);
	expect(
		await note(page).evaluate(
			(element) => (element as unknown as { first?: boolean }).first,
		),
	).toBe(true);
	// The reader's choice stays One word; the voice is remembered on this device.
	expect((await stored(page, "speeedy.listen")).view).toBe("word");
	expect(await stored(page, REMEMBERED)).toEqual(["local-en-us"]);
	// Paused, then played again: still the full text, and the place is kept.
	await pause(page).click();
	await expect(pane(page)).toBeVisible();
	await expect(note(page)).toHaveText(NOTE);
});

test("a remembered voice opens on the full text; One word then keeps it there, saves the choice and explains", async ({
	page,
}) => {
	await page.addInitScript(
		(key) => localStorage.setItem(key, JSON.stringify(["local-en-us"])),
		REMEMBERED,
	);
	await openListen(page, { boundaries: false }, NUMBERED);
	await expect(pane(page)).toBeVisible();
	await expect(note(page)).toHaveCount(0);
	await oneWord(page).click();
	await expect(pane(page)).toBeVisible();
	await expect(fullText(page)).toHaveAttribute("aria-pressed", "true");
	await expect(note(page)).toHaveText(NOTE);
	expect((await stored(page, "speeedy.listen")).view).toBe("word");
	// Nothing was said: changing view never starts the voice.
	expect(await spoken(page)).toEqual([]);
	await fullText(page).click();
	await expect(note(page)).toHaveCount(0);
	expect((await stored(page, "speeedy.listen")).view).toBe("fulltext");
});

test("a remembered voice that reports a word after all is forgotten, and One word comes back", async ({
	page,
}) => {
	await page.addInitScript(
		(key) => localStorage.setItem(key, JSON.stringify(["local-en-us"])),
		REMEMBERED,
	);
	await openListen(page, { msPerWord: 300 }, NUMBERED);
	await oneWord(page).click();
	await expect(pane(page)).toBeVisible();
	await play(page).click();
	await expect(stageWord(page)).toBeVisible();
	await expect(note(page)).toHaveCount(0);
	await expect(oneWord(page)).toHaveAttribute("aria-pressed", "true");
	expect(await stored(page, REMEMBERED)).toEqual([]);
});

test("changing voice in the middle of a text: full text for one that reports sentences, One word again for one that reports words", async ({
	page,
}) => {
	await openListen(page, { quietVoices: ["local-en-gb"], msPerWord: 250 });
	await oneWord(page).click();
	await play(page).click();
	await expect
		.poll(() => stageWord(page).textContent(), { timeout: 10_000 })
		.toMatch(/^s2/);
	await openVoices(page);
	await voiceSelect(page).selectOption("local-en-gb");
	await expect(pane(page)).toBeVisible({ timeout: 10_000 });
	await expect(note(page)).toHaveText(NOTE);
	await expect(pause(page)).toBeVisible();
	await voiceSelect(page).selectOption("local-en-us");
	// This voice already reported words on this visit: One word at once.
	await expect(stageWord(page)).toBeVisible();
	await expect(note(page)).toHaveCount(0);
	await expect(pause(page)).toBeVisible();
	// From one voice to the other and back, no sentence was skipped.
	const said = await sentencesSaid(page);
	for (let i = 1; i < said.length; i++) {
		expect(
			(said[i] as number) - (said[i - 1] as number),
		).toBeGreaterThanOrEqual(0);
		expect((said[i] as number) - (said[i - 1] as number)).toBeLessThanOrEqual(
			1,
		);
	}
	expect(await stored(page, REMEMBERED)).toEqual(["local-en-gb"]);
	expect((await stored(page, "speeedy.listen")).view).toBe("word");
});

test("a text not in English gets the full text and the reason, and no English-only voice is offered", async ({
	page,
}) => {
	await openListen(page, { quietVoices: ["local-fr"], msPerWord: 120 }, FRENCH);
	await oneWord(page).click();
	await play(page).click();
	await expect(pane(page)).toBeVisible({ timeout: 10_000 });
	await expect(note(page)).toHaveText(NOTE);
	await expect(page.getByTestId("listen-note")).toContainText("French");
	await expect(offer(page)).toHaveCount(0);
	expect((await spoken(page))[0]?.voice).toBe("local-fr");
	expect(await stored(page, REMEMBERED)).toEqual(["local-fr"]);
});

/** A Plus reader who agreed to Server Voices, with the Server Voice chosen. */
async function serverVoiceReader(
	page: Page,
	speak: Parameters<Page["route"]>[1],
) {
	await page.addInitScript(() => {
		localStorage.setItem("speeedy.server-voices", "true");
		localStorage.setItem(
			"speeedy.listen",
			JSON.stringify({
				rate: 1,
				voices: { en: "speeedy:server/af_heart" },
				view: "word",
			}),
		);
	});
	await page.route("**/api/plan", (route) =>
		route.fulfill({
			json: planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
		}),
	);
	await page.route("**/api/voice/usage", (route) =>
		route.fulfill({
			json: {
				usedSeconds: 72000,
				limitSeconds: 72000,
				periodKey: "sub:1796256000000",
				account: "acc_a",
			},
		}),
	);
	await page.route("**/api/voice/warm", (route) =>
		route.fulfill({ status: 204 }),
	);
	await page.route("**/api/voice/speak", speak);
}

test("when a Server Voice gives way, the voice that takes over follows the rule under its own name, and both notes fit a 320px phone", async ({
	page,
}) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await serverVoiceReader(page, (route) =>
		route.fulfill({ status: 429, json: { error: "voice_hours_exhausted" } }),
	);
	await openListen(page, { boundaries: false, msPerWord: 150 }, ENGLISH);
	await expect(voiceSelect(page)).toHaveValue("speeedy:server/af_heart");
	await play(page).click();
	const cap = page.getByText(/You've used this month's 20 hours/);
	await expect(cap).toBeVisible();
	await expect(note(page)).toHaveText(NOTE, { timeout: 10_000 });
	await expect(pane(page)).toBeVisible();
	// The browser voice that took over is remembered, never the Server Voice.
	expect(await stored(page, REMEMBERED)).toEqual(["local-en-us"]);
	await expect(voiceSelect(page)).toHaveValue("speeedy:server/af_heart");
	// Both notes are readable: on the screen, apart, and nothing runs off the side.
	await cap.evaluate((element) => element.scrollIntoView({ block: "start" }));
	const boxes = await Promise.all([
		cap.boundingBox(),
		note(page).boundingBox(),
	]);
	const [capBox, noteBox] = boxes;
	expect(capBox && noteBox).toBeTruthy();
	if (capBox && noteBox) {
		expect(noteBox.y).toBeGreaterThanOrEqual(capBox.y + capBox.height - 1);
		expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(321);
	}
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth,
		),
	).toBe(true);
	await shot(page, "server-gave-way-320x640-light");
});

test("when the Server Voice speaks again, its words bring One word back", async ({
	page,
}) => {
	await serverVoiceReader(page, (route) => {
		const { text } = route.request().postDataJSON() as { text: string };
		if (text.startsWith("The quick") || text.startsWith("We will"))
			return route.fulfill({
				status: 503,
				json: { error: "voice_budget_paused" },
			});
		const timings = [...text.matchAll(/\S+/g)].map((match, index) => [
			match.index,
			index * 0.3,
			(index + 1) * 0.3,
		]);
		return route.fulfill({
			path: "static/sample-audio/welcome.af_heart.m4a",
			contentType: "audio/mp4",
			headers: { "x-word-timings": JSON.stringify(timings) },
		});
	});
	await openListen(page, { boundaries: false, msPerWord: 120 }, ENGLISH);
	await play(page).click();
	await expect(note(page)).toHaveText(NOTE, { timeout: 10_000 });
	await expect(stageWord(page)).toBeVisible({ timeout: 12_000 });
	await expect(note(page)).toHaveCount(0);
	expect(await stored(page, REMEMBERED)).toEqual(["local-en-us"]);
});

const SIZES = [
	{ width: 320, height: 640 },
	{ width: 390, height: 844 },
	{ width: 1280, height: 800 },
];

for (const size of SIZES) {
	for (const scheme of ["light", "dark"] as const) {
		test(`the note and its offer fit at ${size.width}px in ${scheme}, and axe passes`, async ({
			page,
		}) => {
			await page.setViewportSize(size);
			await page.addInitScript(
				(key) => localStorage.setItem(key, JSON.stringify(["local-en-us"])),
				REMEMBERED,
			);
			await openListen(page, { boundaries: false }, NUMBERED);
			if (scheme === "dark") await chooseTheme(page, { appearance: "Dark" });
			await oneWord(page).click();
			await expect(note(page)).toBeVisible();
			await expect(offer(page)).toBeVisible();
			await page.evaluate(() => document.fonts.ready);
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth <= window.innerWidth,
				),
			).toBe(true);
			const box = await offer(page).boundingBox();
			expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
			await note(page).scrollIntoViewIfNeeded();
			await shot(page, `note-${size.width}x${size.height}-${scheme}`);
		});
	}
}

async function shot(page: Page, name: string) {
	const folder = process.env.SHOTS;
	if (folder) await page.screenshot({ path: `${folder}/${name}.png` });
}
