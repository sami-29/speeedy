import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { planSnapshot } from "@speeedy/contracts";
import { cancels, type Spoken, spoken, stubSpeech } from "./speech-stub.ts";
import { tapWord } from "./tap-word.ts";
import { chooseTheme } from "./theme.ts";

// Fifty sentences of three words: "s7a s7b s7c." The letter gives the place inside the
// sentence and the number the sentence.
const SENTENCES = Array.from(
	{ length: 50 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

const ENGLISH =
	"The quick brown fox jumps over the lazy dog. We will see what happens when the rain stops and the sun comes out again. It is not a long text, but it has enough of the common words to be known by the reader.";

const pane = (page: Page) => page.getByTestId("listen");
const voiceButton = (page: Page) =>
	page.getByRole("button", { name: /^Voice / });
const now = (page: Page) => pane(page).locator('[data-state="now"]');
const nowText = async (page: Page) =>
	(await now(page).allTextContents()).join("");
const word = (page: Page) => page.getByTestId("word");

const modeButton = (page: Page, name: string) =>
	page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name });

/** Opens the pasted text, which lands paused, and plays it in RSVP. */
async function startPasted(page: Page, text: string = SENTENCES) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(word(page)).toHaveText(/\S/);
	await page.getByRole("button", { name: "Play", exact: true }).click();
}

/** From a playing RSVP to a playing Listen: the switch itself stays quiet until Play. */
async function playListen(page: Page) {
	await modeButton(page, "Listen").click();
	await expect(pane(page)).toBeVisible();
	await page.getByRole("button", { name: "Play", exact: true }).click();
}

/** Pasted text, played and paused at once, then in Listen and paused: the reader before any speech. */
async function openListen(page: Page, text: string = SENTENCES) {
	await startPasted(page, text);
	await page.getByRole("button", { name: "Pause" }).click();
	// RSVP read a few words before the pause: go back to the top of the text.
	await page.getByRole("button", { name: /Back one paragraph/ }).click();
	await modeButton(page, "Listen").click();
	await expect(pane(page)).toBeVisible();
}

test.describe("Listen with browser voices", () => {
	test("is a Reading Mode beside RSVP, Pacer and Ticker", async ({ page }) => {
		await stubSpeech(page);
		await startPasted(page);
		await expect(
			page.getByRole("group", { name: "Reading Mode" }).getByRole("button"),
		).toHaveText(["RSVP", "Pacer", "Ticker", "Listen"]);
	});

	test("a ?mode=listen link opens on the speech Clock", async ({ page }) => {
		await stubSpeech(page, { msPerWord: 1000 });
		await page.goto("/reader");
		await page.getByRole("textbox", { name: "Text to read" }).fill(SENTENCES);
		await page.getByRole("button", { name: "Start" }).click();
		await expect(word(page)).toHaveText(/\S/);
		await page.goto("/reader?mode=listen&wpm=1000");
		await expect(pane(page)).toBeVisible();
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expect
			.poll(async () => (await spoken(page)).length)
			.toBeGreaterThan(0);
		// One word per second from the voice; the timer would race ahead at 1000 WPM.
		await page.waitForTimeout(1200);
		await page.getByRole("button", { name: "Pause", exact: true }).click();
		const count = await page.getByTestId("word-count").textContent();
		const place = Number(count?.match(/^(\d+)/)?.[1] ?? 0);
		expect(place).toBeLessThanOrEqual(4);
	});

	test("speaks one sentence at a time and highlights the word being spoken", async ({
		page,
	}) => {
		await stubSpeech(page);
		await startPasted(page);
		await playListen(page);
		await expect
			.poll(async () => (await spoken(page)).length)
			.toBeGreaterThan(0);
		const first = (await spoken(page))[0] as Spoken;
		expect(first.text).toMatch(/\.$/);
		// Watch the highlight walk through a sentence a word at a time.
		const seen = new Set<string>();
		await expect
			.poll(
				async () => {
					const text = await nowText(page);
					if (text) seen.add(text);
					return [...seen].filter((t) => /^s\d+[abc]$/.test(t)).length;
				},
				{ timeout: 10_000, intervals: [50] },
			)
			.toBeGreaterThanOrEqual(3);
		// One sentence in flight: every sentence spoken so far is a single sentence.
		for (const entry of await spoken(page)) {
			expect(entry.text.match(/\./g)?.length).toBe(1);
		}
	});

	test("after a long pause, the headset's Play starts the voice at the sentence", async ({
		page,
	}) => {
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
		await page.clock.install();
		await openListen(page);
		await page.waitForFunction(() => "pressPlay" in window);
		// Paused, Listen marks the whole sentence: the voice says where the Cursor is.
		await tapWord(page, pane(page), "s5b");
		// The clock held still: the voice starts and stops on s5b.
		const stopped = (await page.evaluate(() => Date.now())) + 1_000;
		await page.clock.pauseAt(stopped);
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await page.getByRole("button", { name: "Pause", exact: true }).click();
		expect((await spoken(page)).at(-1)?.text).toBe("s5b s5c.");

		await page.clock.pauseAt(stopped + 31_000);
		await page.evaluate(() =>
			(window as unknown as { pressPlay: () => void }).pressPlay(),
		);
		await expect(
			page.getByRole("button", { name: "Pause", exact: true }),
		).toBeVisible();
		expect((await spoken(page)).at(-1)?.text).toBe("s5a s5b s5c.");
	});

	test("switching to Listen from a playing mode waits for Play", async ({
		page,
	}) => {
		await stubSpeech(page);
		await startPasted(page);
		await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
		await modeButton(page, "Listen").click();
		await expect(pane(page)).toBeVisible();
		await expect(
			page.getByRole("button", { name: "Play", exact: true }),
		).toBeVisible();
		await page.waitForTimeout(500);
		expect(await spoken(page)).toEqual([]);
	});

	test("the highlighted word is the one the voice is on", async ({ page }) => {
		await stubSpeech(page, { msPerWord: 600 });
		await openListen(page);
		await page.getByRole("button", { name: "Play" }).click();
		await expect.poll(() => nowText(page)).toBe("s1a");
		await expect.poll(() => nowText(page)).toBe("s1b");
		await expect.poll(() => nowText(page)).toBe("s1c.");
		await expect.poll(() => nowText(page)).toBe("s2a");
	});

	test("without word boundaries it highlights the sentence and says so quietly", async ({
		page,
	}) => {
		await stubSpeech(page, { boundaries: false, msPerWord: 700 });
		await openListen(page);
		await page.getByRole("button", { name: "Play" }).click();
		await expect.poll(() => nowText(page)).toBe("s1a s1b s1c.");
		await expect(pane(page)).toHaveAttribute("data-granularity", "sentence");
		await expect(
			page.getByText("This voice highlights the sentence being read."),
		).toBeVisible({ timeout: 5000 });
		await expect
			.poll(() => nowText(page), { timeout: 10_000 })
			.toBe("s2a s2b s2c.");
	});

	test("never promises word sync in what it says", async ({ page }) => {
		await stubSpeech(page, { boundaries: false });
		await openListen(page);
		const text = (
			(await page.locator("main, body").first().textContent()) ?? ""
		).toLowerCase();
		expect(text).not.toMatch(/word[- ]?(by[- ]word )?sync|synced word|in sync/);
	});

	test("the voice speed and the voice choice are kept on this device", async ({
		page,
	}) => {
		await stubSpeech(page);
		await openListen(page);
		await voiceButton(page).click();
		await page.getByRole("button", { name: "Faster voice" }).click();
		await page.getByRole("button", { name: "Faster voice" }).click();
		await expect(page.getByTestId("voice-rate")).toHaveText("1.2×");
		await page.getByLabel("Voice", { exact: true }).selectOption("local-en-gb");
		await page.getByRole("button", { name: "Play" }).click();
		await expect
			.poll(async () => (await spoken(page)).length)
			.toBeGreaterThan(0);
		const first = (await spoken(page))[0] as Spoken;
		expect(first.rate).toBe(1.2);
		expect(first.voice).toBe("local-en-gb");
		// A new visit: the Library reopens the text and the choices are still there.
		await page.reload();
		await expect(word(page)).toHaveText(/\S/);
		await modeButton(page, "Listen").click();
		await voiceButton(page).click();
		await expect(page.getByTestId("voice-rate")).toHaveText("1.2×");
		await expect(page.getByLabel("Voice", { exact: true })).toHaveValue(
			"local-en-gb",
		);
	});

	test("a speed change while it plays carries on from the same place", async ({
		page,
	}) => {
		await stubSpeech(page, { msPerWord: 1500 });
		await openListen(page);
		await voiceButton(page).click();
		await page.getByRole("button", { name: "Play" }).click();
		await expect
			.poll(() => nowText(page), { timeout: 15_000, intervals: [30] })
			.toBe("s1b");
		await page.getByRole("button", { name: "Faster voice" }).click();
		await expect.poll(async () => (await spoken(page)).at(-1)?.rate).toBe(1.1);
		// It starts again from the word it was on, not from the top of the text.
		expect((await spoken(page)).at(-1)?.text).toMatch(/^s1[bc]/);
		await expect.poll(() => nowText(page)).toMatch(/^s1[bc]\.?$/);
	});

	test("lists the voices even when the browser loads them late", async ({
		page,
	}) => {
		await stubSpeech(page, { voicesAfterMs: 400 });
		await openListen(page);
		await voiceButton(page).click();
		const voice = page.getByLabel("Voice", { exact: true });
		await expect(voice.locator("option")).toContainText(
			["Browser default", "Local English", "British English"],
			{ timeout: 5000 },
		);
	});

	test("keeps playing when the tab is hidden", async ({ page }) => {
		await stubSpeech(page, { msPerWord: 150 });
		await startPasted(page);
		await playListen(page);
		await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
		const hide = () =>
			page.evaluate(() => {
				Object.defineProperty(document, "visibilityState", {
					configurable: true,
					get: () => "hidden",
				});
				document.dispatchEvent(new Event("visibilitychange"));
			});
		const before = (await spoken(page)).length;
		await hide();
		await page.waitForTimeout(300);
		await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
		await expect
			.poll(async () => (await spoken(page)).length, { timeout: 8000 })
			.toBeGreaterThan(before);
	});

	test("rewinds a sentence by speaking it again", async ({ page }) => {
		await stubSpeech(page, { msPerWord: 900 });
		await openListen(page);
		await page.getByRole("button", { name: "Play" }).click();
		await expect
			.poll(async () => (await spoken(page)).length)
			.toBeGreaterThan(1);
		await expect
			.poll(() => nowText(page), { timeout: 15_000, intervals: [50] })
			.toBe("s2b");
		const spokenSoFar = (await spoken(page)).length;
		// Part-way through a sentence, back goes to the start of that sentence...
		await page.getByRole("button", { name: /Back one sentence/ }).click();
		await expect
			.poll(async () => (await spoken(page)).length)
			.toBeGreaterThan(spokenSoFar);
		expect((await spoken(page)).at(-1)?.text).toBe("s2a s2b s2c.");
		// ...and from the start of one, to the sentence before.
		await page.getByRole("button", { name: /Back one sentence/ }).click();
		await expect
			.poll(async () => (await spoken(page)).at(-1)?.text)
			.toBe("s1a s1b s1c.");
	});

	test("RSVP, Pacer and Listen keep the Position through every switch", async ({
		page,
	}) => {
		await stubSpeech(page, { msPerWord: 1500 });
		await openListen(page);
		await page.getByRole("button", { name: "Play" }).click();
		await expect
			.poll(() => nowText(page), { timeout: 15_000, intervals: [30] })
			.toBe("s1b");
		await page.getByRole("button", { name: "Pause" }).click();
		const held = await nowText(page);
		await modeButton(page, "Pacer").click();
		await expect(page.getByTestId("pacer")).toBeVisible();
		await expect(
			page.getByTestId("pacer").locator('[data-state="now"]'),
		).toHaveText(held);
		await modeButton(page, "RSVP").click();
		await expect(word(page)).toHaveText(held);
		await modeButton(page, "Listen").click();
		await expect(pane(page)).toBeVisible();
		await expect.poll(() => nowText(page)).toMatch(/^s1[abc]/);
	});

	test("leaving Listen stops the voice and starts nothing new", async ({
		page,
	}) => {
		await stubSpeech(page, { msPerWord: 200 });
		await startPasted(page);
		await playListen(page);
		await expect
			.poll(async () => (await spoken(page)).length)
			.toBeGreaterThan(0);
		const before = await cancels(page);
		await modeButton(page, "RSVP").click();
		await expect(pane(page)).toHaveCount(0);
		expect(await cancels(page)).toBeGreaterThan(before);
		const count = (await spoken(page)).length;
		await page.waitForTimeout(800);
		expect((await spoken(page)).length).toBe(count);
	});

	test("a French document gets the French voice, and the page says so", async ({
		page,
	}) => {
		await stubSpeech(page);
		const french =
			"Le chat est assis sur le tapis et regarde par la fenetre. Il pleut depuis ce matin, et les enfants sont restes a la maison pour jouer avec leurs amis. Nous irons au marche demain si le temps le permet.";
		await openListen(page, french);
		await voiceButton(page).click();
		await expect(
			page.getByText("Server Voices speak English for now"),
		).toBeVisible();
		await expect(page.locator('optgroup[label="Server Voices"]')).toHaveCount(
			0,
		);
		await page.getByRole("button", { name: "Play" }).click();
		await expect
			.poll(async () => (await spoken(page)).length)
			.toBeGreaterThan(0);
		const first = (await spoken(page))[0] as Spoken;
		expect(first.lang).toBe("fr");
		expect(first.voice).toBe("local-fr");
		await expect(page.getByTestId("listen-note")).toContainText(
			/French.*Voix francaise|Voix francaise.*French/,
		);
	});

	test("an English document needs no note about the voice", async ({
		page,
	}) => {
		await stubSpeech(page);
		await openListen(page);
		await expect(page.getByTestId("listen-note")).toHaveCount(0);
	});

	test("says plainly when the browser cannot read aloud", async ({ page }) => {
		await stubSpeech(page, { missing: true });
		await startPasted(page);
		await modeButton(page, "Listen").click();
		await expect(
			page.getByText("This browser cannot read aloud"),
		).toBeVisible();
		await expect(voiceButton(page)).toHaveAttribute("aria-expanded", "true");
		await expect(page.getByRole("combobox", { name: "Voice" })).toBeVisible();
		await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
	});
});

test("English Server Voices need Plus", async ({ page }) => {
	await stubSpeech(page);
	await openListen(page, ENGLISH);
	await voiceButton(page).click();
	await expect(
		page.getByRole("option", { name: "Server Voices come with Plus" }),
	).toBeDisabled();
	await expect(
		page.getByRole("link", { name: "What Plus adds" }),
	).toHaveAttribute("href", "/plus");
});

test("Server Voices ask once, continue on this device and return with word timings", async ({
	page,
}) => {
	await stubSpeech(page, { msPerWord: 180 });
	await page.route("**/api/plan", (route) =>
		route.fulfill({
			json: planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
		}),
	);
	await page.route("**/api/voice/usage", (route) =>
		route.fulfill({
			json: {
				usedSeconds: 64800,
				limitSeconds: 72000,
				periodKey: "sub:1796256000000",
				account: "acc_a",
			},
		}),
	);
	let warms = 0;
	await page.route("**/api/voice/warm", (route) => {
		warms++;
		return route.fulfill({ status: 204 });
	});
	const requests: string[] = [];
	await page.route("**/api/voice/speak", (route) => {
		const { text } = route.request().postDataJSON() as { text: string };
		requests.push(text);
		if (text.startsWith("The quick"))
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
	await openListen(page, ENGLISH);
	await voiceButton(page).click();
	const select = page.getByLabel("Voice", { exact: true });
	await expect(
		page.getByText("18.0 of 20 h used · resets 3 Dec 2 h left this month."),
	).toBeVisible();
	const device = await select.inputValue();
	await select.selectOption("speeedy:server/af_heart");
	await expect(
		page.getByText("Use server voices?", { exact: true }),
	).toBeVisible();
	await page.getByRole("button", { name: "Not now" }).click();
	await expect(select).toHaveValue(device);
	expect(warms).toBe(0);
	expect(requests).toEqual([]);
	await select.selectOption("speeedy:server/bf_lily");
	await expect(
		page.getByText("Use server voices?", { exact: true }),
	).toHaveCount(0);
	await page.getByRole("button", { name: "Use Server Voices" }).click();
	await expect.poll(() => warms).toBe(1);
	await page.getByRole("button", { name: "Play" }).click();
	const busy = page.getByText(
		"Server Voices are busy. Using a Device Voice for now.",
	);
	await expect(busy).toBeVisible();
	await expect
		.poll(() => nowText(page), { timeout: 12000, intervals: [50] })
		.toMatch(/^(We|will|see|what)$/);
	await expect(busy).toHaveCount(0);
	await expect(pane(page)).toHaveAttribute("data-granularity", "word");
	expect((await spoken(page)).map((job) => job.text)).toEqual([
		"The quick brown fox jumps over the lazy dog.",
	]);
	expect(requests.filter((text) => text.startsWith("We will"))).toHaveLength(1);
});

test("with no browser voice, a saved Server Voice plays once Plus is known", async ({
	page,
}) => {
	await stubSpeech(page, { missing: true });
	await page.addInitScript(() => {
		localStorage.setItem("speeedy.server-voices", "true");
		localStorage.setItem(
			"speeedy.listen",
			JSON.stringify({ rate: 1, voices: { en: "speeedy:server/af_heart" } }),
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
				usedSeconds: 0,
				limitSeconds: 72000,
				periodKey: "sub:1796256000000",
				account: "acc_a",
			},
		}),
	);
	await page.route("**/api/voice/warm", (route) =>
		route.fulfill({ status: 204 }),
	);
	const requests: string[] = [];
	await page.route("**/api/voice/speak", (route) => {
		const { text } = route.request().postDataJSON() as { text: string };
		requests.push(text);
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
	await openListen(page, ENGLISH);
	await expect(page.getByText("This browser cannot read aloud")).toHaveCount(0);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect
		.poll(() => requests.length, { timeout: 8000 })
		.toBeGreaterThan(0);
	await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
	expect(requests[0]).toMatch(/^The quick/);
});

/** The saved voice audio, as another tab sees it: `clear` empties it as its sign-out does. */
const voiceAudio = (tab: Page, clear = false) =>
	tab.evaluate(
		(clear) =>
			new Promise<number>((resolve, reject) => {
				const open = indexedDB.open("speeedy-voice-audio", 1);
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction(["clips", "meta"], "readwrite");
					const clips = tx.objectStore("clips");
					const meta = tx.objectStore("meta");
					if (clear) {
						clips.clear();
						meta.clear();
						const generation = crypto.randomUUID();
						meta.put({ key: "\u0000cleared", bytes: 0, used: 1, generation });
					}
					const count = clips.count();
					tx.onerror = () => reject(tx.error);
					tx.oncomplete = () => {
						db.close();
						resolve(count.result);
					};
				};
			}),
		clear,
	);

// Ticket 182: coming back to Listen on the same text used to start saving again.
test("a text open when another tab clears the saved audio never saves again, and the next does", async ({
	page,
	context,
}) => {
	await stubSpeech(page, { missing: true });
	await page.addInitScript(() => {
		localStorage.setItem("speeedy.server-voices", "true");
		localStorage.setItem(
			"speeedy.listen",
			JSON.stringify({ rate: 1, voices: { en: "speeedy:server/af_heart" } }),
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
				usedSeconds: 0,
				limitSeconds: 72000,
				periodKey: "sub:1796256000000",
				account: "acc_a",
			},
		}),
	);
	await page.route("**/api/voice/warm", (route) =>
		route.fulfill({ status: 204 }),
	);
	let requests = 0;
	await page.route("**/api/voice/speak", (route) => {
		requests++;
		const { text } = route.request().postDataJSON() as { text: string };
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
	const play = page.getByRole("button", { name: "Play", exact: true });
	const otherTab = await context.newPage();
	await otherTab.goto("/support");

	await openListen(page, ENGLISH);
	await play.click();
	await expect.poll(() => voiceAudio(otherTab)).toBeGreaterThan(1);
	await page.getByRole("button", { name: "Pause" }).click();
	expect(await voiceAudio(otherTab, true)).toBe(0);

	await modeButton(page, "RSVP").click();
	await expect(pane(page)).toHaveCount(0);
	await modeButton(page, "Listen").click();
	await expect(pane(page)).toBeVisible();
	const before = requests;
	await play.click();
	await expect.poll(() => requests).toBeGreaterThan(before);
	// Long enough for the sentence to have been saved, which the first play did well within.
	await page.waitForTimeout(1_500);
	expect(await voiceAudio(otherTab)).toBe(0);

	await page.getByRole("button", { name: "New text" }).click();
	await expect(page).toHaveURL(/\/library$/);
	await openListen(page, `${ENGLISH} This is another text.`);
	await play.click();
	await expect.poll(() => voiceAudio(otherTab)).toBeGreaterThan(0);
});

// Security L2 and L3: a sign-in change in another tab stops Listen, and the next Account's text
// waits for its own consent.
test("a sign-in change stops Listen, and the next Account is asked before its text is sent", async ({
	page,
}) => {
	await stubSpeech(page, { msPerWord: 300 });
	await page.addInitScript(() => {
		localStorage.setItem("speeedy.server-voices", "true");
		localStorage.setItem(
			"speeedy.listen",
			JSON.stringify({ rate: 1, voices: { en: "speeedy:server/af_heart" } }),
		);
	});
	await page.route("**/api/plan", (route) =>
		route.fulfill({
			json: planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
		}),
	);
	let signedIn = "acc_a";
	await page.route("**/api/voice/usage", (route) =>
		route.fulfill({
			json: {
				usedSeconds: signedIn === "acc_b" ? 36_000 : 0,
				limitSeconds: 72000,
				periodKey: "sub:1796256000000",
				account: signedIn,
			},
		}),
	);
	await page.route("**/api/voice/warm", (route) =>
		route.fulfill({ status: 204 }),
	);
	const asked: { text: string; account?: string }[] = [];
	await page.route("**/api/voice/speak", (route) => {
		const body = route.request().postDataJSON() as {
			text: string;
			account?: string;
		};
		asked.push(body);
		const timings = [...body.text.matchAll(/\S+/g)].map((match, index) => [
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
	await openListen(page, ENGLISH);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect.poll(() => asked.length, { timeout: 8000 }).toBeGreaterThan(0);
	expect(asked[0]?.account).toBe("acc_a");
	await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
	// The consent given before it had an Account is now acc_a's.
	expect(
		await page.evaluate(() => localStorage.getItem("speeedy.server-voices")),
	).toBe(JSON.stringify({ accounts: ["acc_a"] }));

	signedIn = "acc_b";
	await page.evaluate(() =>
		new BroadcastChannel("speeedy.signed-in").postMessage("changed"),
	);
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();
	// Its plan and Voice Hours are on the page before anything plays, so a Server Voice could be.
	await voiceButton(page).click();
	await expect(page.getByText(/^10\.0 of 20 h used/)).toBeVisible();
	const before = asked.length;
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
	// acc_b never agreed: a Device Voice reads on to the end, and nothing more goes to the
	// voice server.
	await expect
		.poll(async () => (await spoken(page)).length, { timeout: 15_000 })
		.toBeGreaterThan(1);
	expect(asked).toHaveLength(before);
});

test("consent from before it had an Account sends no text until the page knows the Account", async ({
	page,
}) => {
	await stubSpeech(page, { msPerWord: 300 });
	await page.addInitScript(() => {
		localStorage.setItem("speeedy.server-voices", "true");
		localStorage.setItem(
			"speeedy.listen",
			JSON.stringify({ rate: 1, voices: { en: "speeedy:server/af_heart" } }),
		);
	});
	await page.route("**/api/plan", (route) =>
		route.fulfill({
			json: planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
		}),
	);
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let waiting = false;
	await page.route("**/api/voice/usage", async (route) => {
		waiting = true;
		await held;
		await route.fulfill({
			json: {
				usedSeconds: 0,
				limitSeconds: 72_000,
				periodKey: "sub:1796256000000",
				account: "acc_a",
			},
		});
	});
	await page.route("**/api/voice/warm", (route) =>
		route.fulfill({ status: 204 }),
	);
	const asked: { account?: string }[] = [];
	await page.route("**/api/voice/speak", (route) => {
		asked.push(route.request().postDataJSON());
		return route.fulfill({ status: 503, json: { error: "busy" } });
	});
	await openListen(page, ENGLISH);
	// The plan is in, so only the Account is missing.
	await expect.poll(() => waiting).toBe(true);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect.poll(async () => (await spoken(page)).length).toBeGreaterThan(0);
	expect(asked).toEqual([]);
	answer();
	await expect.poll(() => asked.length, { timeout: 15_000 }).toBeGreaterThan(0);
	expect(asked.every(({ account }) => account === "acc_a")).toBe(true);
});

test("an answer given before the page knows the Account waits for it, and is never the next Account's", async ({
	page,
}) => {
	await stubSpeech(page, { msPerWord: 300 });
	const kept = JSON.stringify({ accounts: ["acc_old"] });
	await page.addInitScript((stored) => {
		localStorage.setItem("speeedy.server-voices", stored);
	}, kept);
	await page.route("**/api/plan", (route) =>
		route.fulfill({
			json: planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
		}),
	);
	let signedIn = "acc_a";
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	await page.route("**/api/voice/usage", async (route) => {
		const account = signedIn;
		await held;
		await route
			.fulfill({
				json: {
					usedSeconds: 36_000,
					limitSeconds: 72_000,
					periodKey: "sub:1796256000000",
					account,
				},
			})
			.catch(() => undefined);
	});
	await page.route("**/api/voice/warm", (route) =>
		route.fulfill({ status: 204 }),
	);
	const stored = () =>
		page.evaluate(() => localStorage.getItem("speeedy.server-voices"));
	await openListen(page, ENGLISH);
	await voiceButton(page).click();
	const voice = page.getByLabel("Voice", { exact: true });
	const agree = page.getByRole("button", { name: "Use Server Voices" });
	await voice.selectOption("speeedy:server/af_heart");
	await agree.click();
	await expect(agree).toHaveCount(0);
	expect(await stored()).toBe(kept);

	// acc_b signs in before acc_a's Voice Hours are read.
	signedIn = "acc_b";
	await page.evaluate(() =>
		new BroadcastChannel("speeedy.signed-in").postMessage("changed"),
	);
	answer();
	await expect(page.getByText(/^10\.0 of 20 h used/)).toBeVisible();
	expect(await stored()).toBe(kept);
	await voice.selectOption("speeedy:server/af_heart");
	await agree.click();
	await expect
		.poll(stored)
		.toBe(JSON.stringify({ accounts: ["acc_old", "acc_b"] }));
	await expect(voice).toHaveValue("speeedy:server/af_heart");
});

/** Plus, with Voice Hours reads the test answers itself, in any order. */
async function heldVoiceHours(page: Page) {
	await page.route("**/api/plan", (route) =>
		route.fulfill({
			json: planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
		}),
	);
	await page.route("**/api/voice/warm", (route) =>
		route.fulfill({ status: 204 }),
	);
	const reads: ((account: string) => Promise<void>)[] = [];
	await page.route("**/api/voice/usage", (route) => {
		reads.push((account) =>
			route.fulfill({
				json: {
					usedSeconds: 36_000,
					limitSeconds: 72_000,
					periodKey: "sub:1796256000000",
					account,
				},
			}),
		);
	});
	return reads;
}

test("a decline stays when an earlier yes was still waiting for Voice Hours", async ({
	page,
}) => {
	await stubSpeech(page);
	const reads = await heldVoiceHours(page);
	await openListen(page, ENGLISH);
	await voiceButton(page).click();
	await expect.poll(() => reads.length).toBe(1);
	const voice = page.getByLabel("Voice", { exact: true });
	await voice.selectOption("speeedy:server/af_heart");
	await page.getByRole("button", { name: "Use Server Voices" }).click();
	await expect.poll(() => reads.length).toBe(2);
	await voice.selectOption("speeedy:server/bf_lily");
	await page.getByRole("button", { name: "Not now" }).click();
	await expect.poll(() => reads.length).toBe(3);
	const stored = () =>
		page.evaluate(() => localStorage.getItem("speeedy.server-voices"));
	const declined = JSON.stringify({ accounts: [], declined: true });
	await reads[2]?.("acc_a");
	await expect.poll(stored).toBe(declined);
	const late = page.waitForResponse("**/api/voice/usage");
	await reads[1]?.("acc_a");
	await (await late).finished();
	await page.waitForTimeout(300);
	expect(await stored()).toBe(declined);
});

test("consent the browser could not save again is not the next Account's", async ({
	page,
}) => {
	await stubSpeech(page, { msPerWord: 300 });
	await page.addInitScript(() => {
		localStorage.setItem("speeedy.server-voices", "true");
		localStorage.setItem(
			"speeedy.listen",
			JSON.stringify({ rate: 1, voices: { en: "speeedy:server/af_heart" } }),
		);
		// The store is full from here on for the consent.
		const real = Storage.prototype.setItem;
		Storage.prototype.setItem = function (key, value) {
			if (key === "speeedy.server-voices")
				throw new DOMException("full", "QuotaExceededError");
			real.call(this, key, value);
		};
	});
	const reads = await heldVoiceHours(page);
	const asked: string[] = [];
	await page.route("**/api/voice/speak", (route) => {
		asked.push(route.request().postDataJSON().account);
		return route.fulfill({ status: 503, json: { error: "busy" } });
	});
	await openListen(page, ENGLISH);
	await voiceButton(page).click();
	await expect.poll(() => reads.length).toBe(1);
	await reads[0]?.("acc_a");
	const meter = page.getByText(/^10\.0 of 20 h used/);
	await expect(meter).toBeVisible();
	await page.evaluate(() =>
		new BroadcastChannel("speeedy.signed-in").postMessage("changed"),
	);
	await expect(meter).toHaveCount(0);
	await expect.poll(() => reads.length).toBe(2);
	await reads[1]?.("acc_b");
	await expect(meter).toBeVisible();
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect.poll(async () => (await spoken(page)).length).toBeGreaterThan(0);
	expect(asked).toEqual([]);
});

test("A reader given extra Voice Hours sees their real limit, running low and used up", async ({
	page,
}) => {
	await stubSpeech(page, { msPerWord: 180 });
	await page.addInitScript(() =>
		localStorage.setItem("speeedy.server-voices", "true"),
	);
	await page.route("**/api/plan", (route) =>
		route.fulfill({
			json: planSnapshot({
				entitlement: { plan: "plus", status: "active", extraVoiceHours: 10 },
			}),
		}),
	);
	await page.route("**/api/voice/usage", (route) =>
		route.fulfill({
			json: {
				usedSeconds: 27.2 * 3600,
				limitSeconds: 30 * 3600,
				periodKey: "sub:1796256000000",
				account: "acc_a",
			},
		}),
	);
	await page.route("**/api/voice/warm", (route) =>
		route.fulfill({ status: 204 }),
	);
	await page.route("**/api/voice/speak", (route) =>
		route.fulfill({ status: 429, json: { error: "voice_hours_exhausted" } }),
	);
	await openListen(page, ENGLISH);
	await voiceButton(page).click();
	await expect(
		page.getByText("27.2 of 30 h used · resets 3 Dec 2.5 h left this month."),
	).toBeVisible();
	await page
		.getByLabel("Voice", { exact: true })
		.selectOption("speeedy:server/af_heart");
	await page.getByRole("button", { name: "Play" }).click();
	await expect(
		page.getByText(
			"You've used this month's 30 hours of server voices. Back on 3 Dec. Using this device's voice for now.",
		),
	).toBeVisible();
});

test.describe("Listen start", () => {
	test("sends the document's language as a listed value and no text", async ({
		page,
	}) => {
		await stubSpeech(page);
		const events: { event: string; properties: Record<string, unknown> }[] = [];
		await page.route("**/api/e", async (route) => {
			const body = route.request().postDataJSON() as { events: typeof events };
			events.push(...body.events);
			await route.fulfill({ status: 204 });
		});
		await startPasted(page, ENGLISH);
		await playListen(page);
		await expect
			.poll(() => events.filter((e) => e.event === "listen_start").length, {
				timeout: 10_000,
			})
			.toBe(1);
		const sent = events.find((e) => e.event === "listen_start");
		expect(sent?.properties).toMatchObject({
			document_language: "en",
			view: "fulltext",
		});
		expect(JSON.stringify(sent)).not.toMatch(/fox|rain|sun/i);
		// Pausing and playing again is not another start.
		await page.getByRole("button", { name: "Pause" }).click();
		await page.getByRole("button", { name: "Play" }).click();
		await page.waitForTimeout(500);
		expect(events.filter((e) => e.event === "listen_start")).toHaveLength(1);
	});

	test("says the One-word view when that is the view on the page", async ({
		page,
	}) => {
		await stubSpeech(page);
		const events: { event: string; properties: Record<string, unknown> }[] = [];
		await page.route("**/api/e", async (route) => {
			const body = route.request().postDataJSON() as { events: typeof events };
			events.push(...body.events);
			await route.fulfill({ status: 204 });
		});
		await startPasted(page, ENGLISH);
		await page.getByRole("button", { name: "Pause" }).click();
		await modeButton(page, "Listen").click();
		await expect(pane(page)).toBeVisible();
		await page.getByRole("button", { name: "One word", exact: true }).click();
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expect
			.poll(() => events.filter((e) => e.event === "listen_start").length, {
				timeout: 10_000,
			})
			.toBe(1);
		const sent = events.find((e) => e.event === "listen_start");
		expect(sent?.properties).toMatchObject({
			document_language: "en",
			view: "word",
		});
	});
});

test.describe("accessibility and fit", () => {
	for (const viewport of [
		{ name: "390px", width: 390, height: 844 },
		{ name: "desktop", width: 1280, height: 800 },
	]) {
		test(`axe passes on Listen at ${viewport.name}, and it fits`, async ({
			page,
		}) => {
			await stubSpeech(page, { voicesAfterMs: 100 });
			await page.setViewportSize({
				width: viewport.width,
				height: viewport.height,
			});
			await openListen(page);
			await expect(
				page.getByLabel("Voice", { exact: true }).locator("option"),
			).toHaveCount(4);
			await page.evaluate(() => document.fonts.ready);
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
			const fits = await page.evaluate(() => ({
				page: document.documentElement.scrollWidth <= window.innerWidth,
				pane:
					(document
						.querySelector('[data-testid="listen"]')
						?.getBoundingClientRect().right ?? 0) <= window.innerWidth,
			}));
			expect(fits).toEqual({ page: true, pane: true });
		});
	}

	test("axe passes on Listen in dark while it plays", async ({ page }) => {
		await stubSpeech(page, { boundaries: false, msPerWord: 800 });
		await openListen(page);
		await chooseTheme(page, { appearance: "Dark" });
		await expect(page.locator("html")).toHaveAttribute("data-scheme", "dark");
		await page.getByRole("button", { name: "Play" }).click();
		await expect(now(page).first()).toBeVisible();
		await expect(
			page.getByText("This voice highlights the sentence being read."),
		).toBeVisible({ timeout: 5000 });
		// The chrome dims while a Session plays; the check is of the page at rest.
		await page.getByRole("button", { name: "Pause" }).click();
		const results = await new AxeBuilder({ page })
			.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
			.analyze();
		expect(results.violations).toEqual([]);
	});
});
