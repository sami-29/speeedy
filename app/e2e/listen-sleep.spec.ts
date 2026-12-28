import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";

// The sleep timer and background play of Listen. Headless Chromium has no browser voices, so
// speechSynthesis is a stand-in that speaks on a timer. The sleep timer runs on Playwright's
// clock, so a quarter of an hour passes at once. What a real voice does on a locked phone is a
// manual check.

/** Speaks on a timer, a word every `msPerWord`, and reports each word. */
async function stubSpeech(page: Page, msPerWord = 600) {
	await page.addInitScript((perWord) => {
		const define = (name: string, value: unknown) =>
			Object.defineProperty(window, name, { value, configurable: true });
		const voice = {
			voiceURI: "local-en-us",
			name: "Local English",
			lang: "en-US",
			localService: true,
			default: true,
		};
		const spoken: string[] = [];
		(window as unknown as { __spoken: string[] }).__spoken = spoken;
		type Fake = {
			text: string;
			onstart?: (event: unknown) => void;
			onboundary?: (event: unknown) => void;
			onend?: (event: unknown) => void;
		};
		let timers: ReturnType<typeof setTimeout>[] = [];
		class Utterance {
			lang = "";
			voice: unknown = null;
			rate = 1;
			volume = 1;
			text: string;
			constructor(text: string) {
				this.text = text;
			}
		}
		define("SpeechSynthesisUtterance", Utterance);
		define("speechSynthesis", {
			getVoices: () => [voice],
			addEventListener() {},
			removeEventListener() {},
			speak(utterance: Fake) {
				spoken.push(utterance.text);
				const words = [...utterance.text.matchAll(/\S+/g)];
				timers.push(
					setTimeout(() => utterance.onstart?.({}), 5),
					...words.map((word, i) =>
						setTimeout(
							() =>
								utterance.onboundary?.({
									name: "word",
									charIndex: word.index ?? 0,
								}),
							10 + i * perWord,
						),
					),
					setTimeout(() => utterance.onend?.({}), 10 + words.length * perWord),
				);
			},
			cancel() {
				for (const timer of timers) clearTimeout(timer);
				timers = [];
			},
		});
	}, msPerWord);
}

/** Sentences of three words: "s7a s7b s7c." */
const sentences = (count: number) =>
	Array.from(
		{ length: count },
		(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
	).join(" ");

const spoken = (page: Page) =>
	page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);

const pane = (page: Page) => page.getByTestId("listen");
const nowText = async (page: Page) =>
	(await pane(page).locator('[data-state="now"]').allTextContents()).join("");
const word = (page: Page) => page.getByTestId("word");
const play = (page: Page) =>
	page.getByRole("button", { name: "Play", exact: true });
const pause = (page: Page) =>
	page.getByRole("button", { name: "Pause", exact: true });
const sleepTimer = (page: Page) => page.getByLabel("Sleep timer");

const listenButton = (page: Page) =>
	page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name: "Listen" });

/** Pasted text, which lands paused in RSVP, then Listen, still paused. */
async function openListen(page: Page, text: string) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	// The first text builds two workers, which a loaded machine takes a while over.
	await expect(word(page)).toHaveText(/\S/, { timeout: 15_000 });
	await listenButton(page).click();
	await expect(pane(page)).toBeVisible();
	const voice = page.getByRole("button", { name: /^Voice / });
	if ((await voice.getAttribute("aria-expanded")) !== "true")
		await voice.click();
	await expect(voice).toHaveAttribute("aria-expanded", "true");
}

test.describe("Listen sleep timer", () => {
	test("offers 15, 30 and 45 minutes, 1 hour and end of chapter, off by default", async ({
		page,
	}) => {
		await stubSpeech(page);
		await openListen(page, sentences(3));
		await expect(sleepTimer(page).locator("option")).toHaveText([
			"Off",
			"15 minutes",
			"30 minutes",
			"45 minutes",
			"1 hour",
			"End of chapter",
		]);
		await expect(sleepTimer(page)).toHaveValue("off");
	});

	test("a running timer shows while Voice is closed", async ({ page }) => {
		await stubSpeech(page);
		await openListen(page, sentences(3));
		const voice = page.getByRole("button", { name: /^Voice / });
		const note = page.getByTestId("listen-sleep-note");

		await sleepTimer(page).selectOption({ label: "15 minutes" });
		await voice.click();
		await expect(note).toHaveText("Stops in 15 min");

		await voice.click();
		await sleepTimer(page).selectOption({ label: "End of chapter" });
		await voice.click();
		await expect(note).toHaveText("Stops at the end of the chapter");

		await voice.click();
		await sleepTimer(page).selectOption({ label: "Off" });
		await voice.click();
		await expect(note).toHaveCount(0);
	});

	test("after 15 minutes it pauses on the current word and keeps the Position", async ({
		page,
	}) => {
		await page.clock.install();
		await stubSpeech(page);
		await openListen(page, sentences(100));
		await play(page).click();
		await sleepTimer(page).selectOption({ label: "15 minutes" });
		await expect.poll(() => nowText(page)).toMatch(/^s[2-9]/);
		await expect(pause(page)).toBeVisible();

		await page.clock.fastForward("15:01");

		await expect(play(page)).toBeVisible();
		await expect(sleepTimer(page)).toHaveValue("off");
		const held = await nowText(page);
		const count = (await spoken(page)).length;
		await page.clock.fastForward("01:00");
		expect(await nowText(page)).toBe(held);
		expect((await spoken(page)).length).toBe(count);

		// A new visit opens on the word it stopped on.
		await page.reload();
		await expect(word(page)).toHaveText(held);
	});

	test("end of chapter pauses at the next chapter", async ({ page }) => {
		await stubSpeech(page, 200);
		await page.goto("/reader");
		await page.getByLabel("Choose a file").setInputFiles({
			name: "chapters.md",
			mimeType: "text/markdown",
			buffer: Buffer.from(
				"# Alpha\n\none two three. four five six.\n\n# Omega\n\nseven eight nine.\n",
			),
		});
		await expect(word(page)).toHaveText("Alpha");
		await listenButton(page).click();
		await page.getByRole("button", { name: /^Voice / }).click();
		await sleepTimer(page).selectOption({ label: "End of chapter" });
		await play(page).click();
		await expect(pause(page)).toBeVisible();
		await expect(play(page)).toBeVisible({ timeout: 15_000 });
		await expect.poll(() => nowText(page)).toBe("Omega");
		await expect(sleepTimer(page)).toHaveValue("off");
		const heard = await spoken(page);
		expect(heard.at(-1)).toBe("four five six.");
	});

	test("fades the voice out over the last 10 seconds", async ({ page }) => {
		await page.clock.install();
		await page.addInitScript(() => {
			type Ramp = { value: number; seconds: number };
			const ramps: Ramp[] = [];
			(window as unknown as { __ramps: Ramp[] }).__ramps = ramps;
			const from = new WeakMap<AudioParam, number>();
			const set = AudioParam.prototype.setValueAtTime;
			const ramp = AudioParam.prototype.linearRampToValueAtTime;
			AudioParam.prototype.setValueAtTime = function (value, time) {
				from.set(this, time);
				return set.call(this, value, time);
			};
			AudioParam.prototype.linearRampToValueAtTime = function (value, time) {
				ramps.push({ value, seconds: time - (from.get(this) ?? time) });
				return ramp.call(this, value, time);
			};
		});
		const longFades = () =>
			page.evaluate(() =>
				(
					window as unknown as {
						__ramps: { value: number; seconds: number }[];
					}
				).__ramps.filter((each) => each.value === 0 && each.seconds > 3),
			);
		// A built-in sample: its voice plays through the page's own audio.
		await page.goto("/library");
		await page.getByRole("button", { name: /Welcome to Speeedy/ }).click();
		await expect(word(page)).toHaveText(/\S/);
		await listenButton(page).click();
		await page.getByRole("button", { name: /^Voice / }).click();
		await sleepTimer(page).selectOption({ label: "15 minutes" });

		await page.clock.fastForward("14:30");
		expect(await longFades()).toEqual([]);
		await play(page).click();
		await expect(pause(page)).toBeVisible();
		await page.clock.fastForward("00:22");
		await expect.poll(async () => (await longFades()).length).toBe(1);
		const [fade] = await longFades();
		expect(fade?.seconds).toBeLessThanOrEqual(10);
		await expect(pause(page)).toBeVisible();

		await page.clock.fastForward("00:15");
		await expect(play(page)).toBeVisible();
	});
});

test("on a small phone Listen's settings never cover the bottom bar", async ({
	page,
}) => {
	await page.setViewportSize({ width: 320, height: 568 });
	await stubSpeech(page);
	await openListen(page, sentences(40));
	await settled(page);
	// The settings keep to their own room, with at least a whole row of it, and scroll.
	const room = await page
		.getByTestId("listen-settings")
		.evaluate((settings) => {
			const box = settings.parentElement as HTMLElement;
			const bar = document.querySelector('[data-testid="controls"]') as Element;
			return {
				bottom: box.getBoundingClientRect().bottom,
				height: box.getBoundingClientRect().height,
				bar: bar.getBoundingClientRect().top,
			};
		});
	expect(room.bottom).toBeLessThanOrEqual(room.bar + 0.5);
	expect(room.height).toBeGreaterThanOrEqual(52);
	await sleepTimer(page).selectOption({ label: "30 minutes" });
	await expect(sleepTimer(page)).toHaveValue("30");
	await expect(play(page)).toBeInViewport({ ratio: 1 });
});

/** Remembers the Media Session handlers the page sets, so a test can press them. */
async function watchMediaSession(page: Page) {
	await page.addInitScript(() => {
		const handlers: Record<string, (() => void) | null> = {};
		(window as unknown as { __media: typeof handlers }).__media = handlers;
		const session = navigator.mediaSession;
		const set = session.setActionHandler.bind(session);
		session.setActionHandler = (action, handler) => {
			handlers[action] = handler as (() => void) | null;
			set(action, handler);
		};
	});
}

const media = (page: Page) =>
	page.evaluate(() => ({
		title: navigator.mediaSession.metadata?.title ?? null,
		state: navigator.mediaSession.playbackState,
	}));

const press = (page: Page, action: string) =>
	page.evaluate((name) => {
		const handler = (
			window as unknown as { __media: Record<string, (() => void) | null> }
		).__media[name];
		if (!handler) throw new Error(`No Media Session handler for ${name}.`);
		handler();
	}, action);

const hide = (page: Page) =>
	page.evaluate(() => {
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => "hidden",
		});
		document.dispatchEvent(new Event("visibilitychange"));
	});

/** The Sessions the Library holds. */
const sessions = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<{ finished?: boolean; wordsRead: number }[]>(
				(resolve, reject) => {
					const request = indexedDB.open("speeedy-library");
					request.onerror = () => reject(request.error);
					request.onsuccess = () => {
						const db = request.result;
						const all = db
							.transaction("sessions")
							.objectStore("sessions")
							.getAll();
						all.onsuccess = () => {
							db.close();
							resolve(all.result);
						};
						all.onerror = () => reject(all.error);
					};
				},
			),
	);

test.describe("Listen in the background", () => {
	test("names the text to the device, and its controls play, pause and seek", async ({
		page,
	}) => {
		await watchMediaSession(page);
		await stubSpeech(page);
		await openListen(page, sentences(40));
		const title = (
			await page.getByTestId("reader-source").textContent()
		)?.trim();
		await expect.poll(async () => (await media(page)).title).toBe(title);

		await play(page).click();
		await expect.poll(async () => (await media(page)).state).toBe("playing");
		await press(page, "pause");
		await expect(play(page)).toBeVisible();
		await expect.poll(async () => (await media(page)).state).toBe("paused");
		await press(page, "play");
		await expect(pause(page)).toBeVisible();
		await press(page, "seekforward");
		await expect.poll(async () => (await spoken(page)).at(-1)).toMatch(/^s2a/);
		await press(page, "seekbackward");
		await expect.poll(async () => (await spoken(page)).at(-1)).toMatch(/^s1a/);

		// Leaving Listen hands the controls back.
		await page
			.getByRole("group", { name: "Reading Mode" })
			.getByRole("button", { name: "RSVP" })
			.click();
		await expect.poll(async () => (await media(page)).title).toBeNull();
	});

	test("a text that ends while the page is hidden is recorded as finished", async ({
		page,
	}) => {
		await stubSpeech(page, 300);
		await openListen(page, sentences(4));
		await play(page).click();
		await expect(pause(page)).toBeVisible();
		await hide(page);
		await expect(play(page)).toBeVisible({ timeout: 15_000 });
		await expect
			.poll(async () => (await sessions(page)).map((each) => each.finished))
			.toEqual([true]);
		expect((await sessions(page))[0]?.wordsRead).toBe(12);
	});
});
