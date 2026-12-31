import { expect, type Page, test } from "@playwright/test";

// Listen on a built-in sample document plays the pre-generated static audio and Word Timings
// for everyone (including anonymous readers), never calling any Worker voice route or touching
// Voice Hours.
test.use({ serviceWorkers: "block" });

const pane = (page: Page) => page.getByTestId("listen");
const nowText = async (page: Page) =>
	(await pane(page).locator('[data-state="now"]').allTextContents()).join("");
const voiceSelect = (page: Page) => page.getByLabel("Voice", { exact: true });

/** Stub browser speechSynthesis so we can prove the browser voice was never used. */
async function stubSpeech(page: Page) {
	await page.addInitScript(() => {
		const define = (name: string, value: unknown) =>
			Object.defineProperty(window, name, { value, configurable: true });
		const spoken: string[] = [];
		(window as unknown as { __spoken: string[] }).__spoken = spoken;
		const voices = [
			{
				voiceURI: "local-en-us",
				name: "Local English",
				lang: "en-US",
				localService: true,
				default: true,
			},
		];
		class Utterance {
			lang = "";
			voice: unknown = null;
			rate = 1;
			pitch = 1;
			volume = 1;
			text: string;
			constructor(text: string) {
				this.text = text;
			}
		}
		define("SpeechSynthesisUtterance", Utterance);
		define("speechSynthesis", {
			speaking: false,
			pending: false,
			paused: false,
			getVoices: () => voices,
			addEventListener: () => {},
			removeEventListener: () => {},
			speak(utterance: { text: string; onend?: () => void }) {
				spoken.push(utterance.text);
				setTimeout(() => utterance.onend?.(), 100);
			},
			cancel() {},
		});
	});
}

async function openSample(page: Page) {
	// Anonymous reader opens a sample document from the empty Library.
	await page.goto("/library");
	await page.getByRole("button", { name: /Welcome to Speeedy/ }).click();
	await expect(page).toHaveURL(/\/reader/);
	await expect(page.getByTestId("word")).toHaveText(/\S/);

	// It opens paused at the top: switch to Listen.
	await page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name: "Listen" })
		.click();
	await expect(pane(page)).toBeVisible();
}

test.describe("Listen on pre-generated sample audio", () => {
	for (const viewport of [
		{ width: 390, height: 844 },
		{ width: 1440, height: 900 },
	]) {
		test(`keeps the text in view when changing voice at ${viewport.width}px`, async ({
			page,
		}) => {
			await page.setViewportSize(viewport);
			await stubSpeech(page);
			await openSample(page);
			await page.evaluate(() => document.fonts.ready);
			const height = () => pane(page).evaluate((el) => el.clientHeight);
			// On a phone the row choosing Full text or One word takes a share of the height.
			const least = viewport.height * (viewport.width < 600 ? 0.32 : 0.4);
			expect(await height()).toBeGreaterThanOrEqual(least);

			const voice = page.getByRole("button", { name: /^Voice / });
			await expect(voice).toHaveAccessibleName(
				"Voice Heart (Server Voice, free sample)",
			);
			await expect(voice).toHaveAttribute("aria-expanded", "false");
			await voice.press("Enter");
			await page.keyboard.press("Tab");
			await expect(voiceSelect(page)).toBeFocused();
			await voiceSelect(page).selectOption("local-en-us");
			await page.keyboard.press("Shift+Tab");
			await expect(voice).toBeFocused();
			await page.keyboard.press("Space");
			await expect(voice).toHaveAccessibleName("Voice Local English");
			await expect(voiceSelect(page)).toBeHidden();
			expect(await height()).toBeGreaterThanOrEqual(least);

			await voice.press("Enter");
			await page.getByLabel("Sleep timer", { exact: true }).selectOption("15");
			await voice.press("Enter");
			await expect(page.getByTestId("listen-sleep-note")).toBeVisible();
			expect(await height()).toBeGreaterThanOrEqual(least);
		});
	}

	for (const older of [false, true]) {
		test(`never leaves half a line at rest${older ? " in a browser without caretPositionFromPoint" : ""}`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 390, height: 844 });
			await stubSpeech(page);
			if (older)
				await page.addInitScript(() => {
					Reflect.deleteProperty(Document.prototype, "caretPositionFromPoint");
				});
			await openSample(page);
			await page.evaluate(() => document.fonts.ready);
			// Lines of text that cross an edge of what is drawn: the pane, less the clip.
			const cut = () =>
				pane(page).evaluate((frame) => {
					const lines: DOMRect[] = [];
					const walk = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT);
					while (walk.nextNode()) {
						const range = document.createRange();
						range.selectNodeContents(walk.currentNode);
						lines.push(...range.getClientRects());
					}
					const text = [...frame.querySelectorAll<HTMLElement>("*")].find(
						(el) => el.style.clipPath,
					);
					const box = frame.getBoundingClientRect();
					let top = box.top + frame.clientTop;
					let bottom = top + frame.clientHeight;
					if (text) {
						const [first = 0, , last = first] = (
							text.style.clipPath.match(/-?[\d.]+(?=px|[ )])/g) ?? []
						).map(Number);
						const rect = text.getBoundingClientRect();
						top = Math.max(top, rect.top + first);
						bottom = Math.min(bottom, rect.bottom - last);
					}
					return {
						lines: lines.length,
						cut: lines.filter((rect) => {
							const over = (edge: number) =>
								rect.top < edge - 1.5 && rect.bottom > edge + 1.5;
							return over(top) || over(bottom);
						}).length,
					};
				});
			expect((await cut()).lines).toBeGreaterThan(20);
			for (const y of [0, 37, 111, 205]) {
				await pane(page).evaluate((frame, top) => {
					frame.scrollTop = top;
				}, y);
				await expect.poll(async () => (await cut()).cut).toBe(0);
			}
		});
	}

	test("plays static audio with word timings for an anonymous reader without calling /api/voice", async ({
		page,
	}) => {
		await stubSpeech(page);

		const voiceApiRequests: string[] = [];
		const sampleAudioRequests: string[] = [];
		page.on("request", (request) => {
			const url = request.url();
			if (/\/api\/voice\b/.test(url)) voiceApiRequests.push(url);
			if (/\/sample-audio\//.test(url)) sampleAudioRequests.push(url);
		});

		await openSample(page);

		// Pre-generated Server Voice is selected by default on the sample document.
		await expect(voiceSelect(page)).toHaveValue(/^speeedy:sample\//);

		await page.getByRole("button", { name: "Play" }).click();

		// Static audio & timings are fetched and word-by-word highlighting advances.
		const seen = new Set<string>();
		await expect
			.poll(
				async () => {
					const text = await nowText(page);
					if (text) seen.add(text);
					return seen.size;
				},
				{ timeout: 10_000, intervals: [50] },
			)
			.toBeGreaterThanOrEqual(3);

		await expect(pane(page)).toHaveAttribute("data-granularity", "word");
		expect(sampleAudioRequests.some((url) => url.endsWith(".m4a"))).toBe(true);
		expect(sampleAudioRequests.some((url) => url.endsWith(".json"))).toBe(true);
		expect(voiceApiRequests).toEqual([]);
		expect(
			await page.evaluate(
				() => (window as unknown as { __spoken: string[] }).__spoken,
			),
		).toEqual([]);
	});
});
