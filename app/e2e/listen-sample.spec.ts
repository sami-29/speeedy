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

test.describe("Listen on pre-generated sample audio", () => {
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

		// Anonymous reader opens a sample document from the empty Library.
		await page.goto("/library");
		await page.getByRole("button", { name: /Welcome to Speeedy/ }).click();
		await expect(page).toHaveURL(/\/reader/);
		await expect(page.getByTestId("word")).toHaveText(/\S/);

		// Pause RSVP, rewind to top, switch to Listen.
		await page.getByRole("button", { name: "Pause" }).click();
		await page.getByRole("button", { name: /Back one paragraph/ }).click();
		await page
			.getByRole("group", { name: "Reading Mode" })
			.getByRole("button", { name: "Listen" })
			.click();
		await expect(pane(page)).toBeVisible();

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
