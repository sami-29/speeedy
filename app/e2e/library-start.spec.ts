import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { openHydrated } from "./hydrated.ts";
import { settled } from "./motion.ts";

// Reading starts in the Library (one input row, Recent cards), and the public pages show a
// silent live word demo.

const WORDS = Array.from({ length: 400 }, (_, i) => `word${i + 1}`);
const LINK = "https://example.com/some-article";
const LINK_MESSAGE =
	"Speeedy can't open links. Open the page, copy its text and paste it here.";
const TEXT = WORDS.join(" ");
const TITLED = `Heading words\n\n${TEXT}`;
const DEMO_TITLE = "Welcome to Speeedy";

const SEARCH_PAGES = [
	"/pdf-speed-reader",
	"/epub-speed-reader",
	"/adhd-reading-tool",
	"/reading-speed-test",
	"/text-to-speech-reader",
	"/spreeder-alternative",
	"/swiftread-alternative",
];

// /reading-speed-test has no paste box: it holds the Benchmark, and nothing may move beside
// a timed read.
const PASTE_PAGES = SEARCH_PAGES.filter(
	(path) => path !== "/reading-speed-test",
);

const word = (page: Page) => page.getByTestId("word");
const demo = (page: Page) => page.getByTestId("live-demo");
const demoWord = (page: Page) => demo(page).getByTestId("demo-word");
const textbox = (page: Page) =>
	page.getByRole("textbox", { name: "Text to read" });
const card = (page: Page, title: string) =>
	page.getByTestId("recent-card").filter({ hasText: title });

/** Paste a text into the Library's input row and open it. It lands paused. */
async function keep(page: Page, text: string) {
	await page.goto("/library");
	await textbox(page).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page).toHaveURL(/\/reader$/);
	await expect(word(page)).toHaveText(/\S/);
}

/** Dispatches a paste on the page itself, not on a field. */
async function pasteOnPage(page: Page, text: string) {
	await page.evaluate((value) => {
		const data = new DataTransfer();
		data.setData("text/plain", value);
		document.body.dispatchEvent(
			new ClipboardEvent("paste", {
				clipboardData: data,
				bubbles: true,
				cancelable: true,
			}),
		);
	}, text);
}

async function libraryDocuments(page: Page) {
	return page.evaluate(
		() =>
			new Promise<{ title: string; source: string }[]>((resolve, reject) => {
				const open = indexedDB.open("speeedy-library");
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const all = open.result
						.transaction("documents")
						.objectStore("documents")
						.getAll();
					all.onsuccess = () => {
						resolve(all.result);
						open.result.close();
					};
				};
			}),
	);
}

test.describe("where reading starts", () => {
	test("/reader with no document goes to the Library", async ({ page }) => {
		await page.goto("/reader");
		await expect(page).toHaveURL(/\/library$/);
		await expect(textbox(page)).toBeVisible();
		await expect(page.getByTestId("start-panel")).toHaveCount(0);
	});

	test("New text goes back to the Library, and /reader stays there", async ({
		page,
	}) => {
		await keep(page, TEXT);
		await page.getByRole("button", { name: "New text", exact: true }).click();
		await expect(page).toHaveURL(/\/library$/);
		await page.goto("/reader");
		await expect(page).toHaveURL(/\/library$/);
		await expect(word(page)).toHaveCount(0);
	});

	test("the wordmark inside the app goes to the Library", async ({ page }) => {
		await page.goto("/stats");
		await page.getByRole("link", { name: "Speeedy", exact: true }).click();
		await expect(page).toHaveURL(/\/library$/);
	});

	test("the wordmark on a public page still goes home", async ({ page }) => {
		await page.goto("/learn");
		await expect(
			page.getByRole("link", { name: "Speeedy", exact: true }),
		).toHaveAttribute("href", "/");
	});
});

test.describe("the input row", () => {
	test("holds a paste box, a file picker and Try the demo", async ({
		page,
	}) => {
		await page.goto("/library");
		const row = page.getByTestId("intake-panel");
		await expect(
			row.getByRole("textbox", { name: "Text to read" }),
		).toBeVisible();
		await expect(row.getByLabel("Choose a file")).toHaveAttribute(
			"type",
			"file",
		);
		await expect(
			row.getByRole("button", { name: "Try the demo" }),
		).toBeVisible();
	});

	test("Try the demo opens the demo document in the reader", async ({
		page,
	}) => {
		await page.goto("/library");
		await page
			.getByTestId("intake-panel")
			.getByRole("button", { name: "Try the demo" })
			.click();
		await expect(page).toHaveURL(/\/reader$/);
		await expect(word(page)).toHaveText("Welcome");
		await expect(page.getByTestId("reader-source")).toHaveAttribute(
			"data-source",
			"demo",
		);
	});

	test("Start with nothing pasted asks for text and stays", async ({
		page,
	}) => {
		await page.goto("/library");
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await expect(page.getByRole("alert")).toHaveText("Paste some text first.");
		await expect(page).toHaveURL(/\/library$/);
	});

	test("a pasted link alone says Speeedy can't open links, keeps the text and stays", async ({
		page,
	}) => {
		await page.goto("/library");
		await textbox(page).fill(`${LINK}\n`);
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await expect(page.getByRole("alert")).toHaveText(LINK_MESSAGE);
		await expect(textbox(page)).toHaveValue(`${LINK}\n`);
		await expect(page).toHaveURL(/\/library$/);
		// Editing the text takes the message away, and text with links still opens.
		await textbox(page).fill(`Read ${LINK} and then ${TEXT}`);
		await expect(page.getByRole("alert")).toHaveCount(0);
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await expect(page).toHaveURL(/\/reader$/);
	});

	test("a link pasted anywhere on the page follows the same rule", async ({
		page,
	}) => {
		await page.goto("/library");
		await expect(textbox(page)).toBeVisible();
		await pasteOnPage(page, LINK);
		await expect(textbox(page)).toHaveValue(LINK);
		await page.keyboard.press("Enter");
		await expect(page.getByRole("alert")).toHaveText(LINK_MESSAGE);
		await expect(page.getByText("Pasted. Press Start to read it.")).toHaveCount(
			0,
		);
		await expect(page).toHaveURL(/\/library$/);
		// A real text pasted next clears the old message.
		await pasteOnPage(page, TITLED);
		await expect(page.getByRole("alert")).toHaveCount(0);
	});

	test("a link dropped alone lands in the box with the same message", async ({
		page,
	}) => {
		await page.goto("/library");
		const data = await page.evaluateHandle((link) => {
			const transfer = new DataTransfer();
			transfer.setData("text/plain", link);
			return transfer;
		}, LINK);
		const row = page.getByTestId("intake-panel");
		await row.dispatchEvent("dragover", { dataTransfer: data });
		await row.dispatchEvent("drop", { dataTransfer: data });
		await expect(page.getByRole("alert")).toHaveText(LINK_MESSAGE);
		await expect(textbox(page)).toHaveValue(LINK);
		await expect(page).toHaveURL(/\/library$/);
	});

	// As 1.x did: the paste fills the box, and Start reads it.
	test("pasting anywhere on the page loads the text", async ({ page }) => {
		await page.goto("/library");
		await expect(textbox(page)).toBeVisible();
		await pasteOnPage(page, TITLED);
		await expect(textbox(page)).toHaveValue(TITLED);
		await expect(page).toHaveURL(/\/library$/);
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await expect(word(page)).toHaveText("Heading");
	});

	test("a paste into a field stays in the field", async ({ page }) => {
		await page.goto("/library");
		await textbox(page).focus();
		await textbox(page).dispatchEvent("paste", {
			clipboardData: await page.evaluateHandle(() => {
				const data = new DataTransfer();
				data.setData("text/plain", "ignored by the page");
				return data;
			}),
		});
		await page.waitForTimeout(500);
		await expect(textbox(page)).toHaveValue("");
		await expect(page).toHaveURL(/\/library$/);
	});

	test("a text kept here follows the reader's remove-citations setting", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem(
				"speeedy.reader",
				JSON.stringify({ removeCitations: true }),
			),
		);
		await keep(page, `Water [1] boils. ${TEXT}`);
		await page.goto("/library");
		await page.getByRole("button", { name: "Table", exact: true }).click();
		await expect(
			page.getByRole("row").filter({ hasText: "Water boils." }),
		).toHaveCount(1);
	});

	test("a file dropped on the row opens it", async ({ page }) => {
		await page.goto("/library");
		const data = await page.evaluateHandle((text) => {
			const transfer = new DataTransfer();
			transfer.items.add(
				new File([text], "dropped.txt", { type: "text/plain" }),
			);
			return transfer;
		}, TEXT);
		const row = page.getByTestId("intake-panel");
		await row.dispatchEvent("dragover", { dataTransfer: data });
		await row.dispatchEvent("drop", { dataTransfer: data });
		await expect(page).toHaveURL(/\/reader$/);
		await expect(word(page)).toHaveText("word1");
	});
});

test.describe("Recent cards", () => {
	test("show the title and progress, and one tap resumes at the saved Position", async ({
		page,
	}) => {
		await keep(page, TITLED);
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expect(word(page)).toHaveText(/^word([5-9]|\d\d)/, {
			timeout: 8000,
		});
		await page.getByRole("button", { name: "Pause" }).click();
		const paused = (await word(page).textContent()) ?? "";
		const index = WORDS.indexOf(paused);
		expect(index).toBeGreaterThan(0);

		await page.goto("/library");
		const recent = card(page, "Heading words");
		await expect(recent).toHaveCount(1);
		await recent.getByRole("button", { name: /^Resume \d+%/ }).click();
		await expect(page).toHaveURL(/\/reader$/);
		await expect(word(page)).toHaveText(/\S/);
		const resumed = (await word(page).textContent()) ?? "";
		expect(WORDS.indexOf(resumed)).toBeGreaterThanOrEqual(index);
		expect(WORDS.indexOf(resumed)).toBeLessThan(index + 8);
	});

	test("a text not read yet offers Start", async ({ page }) => {
		await keep(page, TITLED);
		await page.goto("/library");
		await card(page, "Heading words")
			.getByRole("button", { name: /^Start/ })
			.click();
		await expect(page).toHaveURL(/\/reader$/);
		await expect(word(page)).toHaveText("Heading");
	});

	test("the cards and table choice is remembered", async ({ page }) => {
		await keep(page, TITLED);
		await page.goto("/library");
		await expect(card(page, "Heading words")).toHaveCount(1);
		await expect(page.getByRole("table")).toHaveCount(0);
		const table = page.getByRole("button", { name: "Table", exact: true });
		await table.click();
		await expect(table).toHaveAttribute("aria-pressed", "true");
		await expect(
			page.getByRole("row").filter({ hasText: "Heading words" }),
		).toHaveCount(1);
		await expect(page.getByTestId("recent-card")).toHaveCount(0);
		await page.reload();
		await expect(
			page.getByRole("row").filter({ hasText: "Heading words" }),
		).toHaveCount(1);
		await page.getByRole("button", { name: "Cards", exact: true }).click();
		await page.reload();
		await expect(card(page, "Heading words")).toHaveCount(1);
	});

	test("a card renames and deletes its document, with Undo", async ({
		page,
	}) => {
		await keep(page, TITLED);
		await page.goto("/library");
		await page.getByRole("button", { name: "Edit Heading words" }).click();
		await page.getByRole("textbox", { name: "Title" }).fill("New name");
		await page.getByRole("button", { name: "Save" }).click();
		await expect(card(page, "New name")).toHaveCount(1);
		await page.getByRole("button", { name: "Delete New name" }).click();
		await expect(card(page, "New name")).toHaveCount(0);
		await page.getByRole("button", { name: "Undo" }).click();
		await expect(card(page, "New name")).toHaveCount(1);
	});
});

test.describe("the first visit", () => {
	const line = (page: Page) =>
		page.getByText("Prefer a dyslexia-friendly font?");

	test("offers the dyslexia font once, and it switches the font", async ({
		page,
	}) => {
		await page.goto("/library");
		await expect(line(page)).toBeVisible();
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await page.getByRole("button", { name: "Turn it on" }).click();
		await expect(page.getByText(/Dyslexia-friendly font on/)).toBeVisible();
		await page.getByRole("button", { name: "Try the demo" }).click();
		await expect(word(page)).toHaveText("Welcome");
		expect(
			await word(page).evaluate((node) => getComputedStyle(node).fontFamily),
		).toContain("OpenDyslexic");
		await page.goto("/library");
		await expect(textbox(page)).toBeVisible();
		await expect(line(page)).toHaveCount(0);
	});

	test("the line is gone on the next visit even when nothing was pressed", async ({
		page,
	}) => {
		await page.goto("/library");
		await expect(line(page)).toBeVisible();
		await page.reload();
		await expect(page.getByTestId("library-empty")).toBeVisible();
		await expect(line(page)).toHaveCount(0);
	});

	test("a Library with a document does not offer it", async ({ page }) => {
		// The first visit to the Library happens with a document already in it.
		await page.goto("/");
		await textbox(page).fill(TITLED);
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await expect(word(page)).toHaveText("Heading");
		await page.goto("/library");
		await expect(card(page, "Heading words")).toHaveCount(1);
		await expect(line(page)).toHaveCount(0);
	});
});

test.describe("the front door", () => {
	test("Try the demo opens the same document as the Library's", async ({
		page,
	}) => {
		await page.goto("/");
		await page.getByRole("button", { name: "Try the demo" }).click();
		await expect(page).toHaveURL(/\/reader$/);
		await expect(word(page)).toHaveText("Welcome");
		await expect(page.getByTestId("reader-source")).toHaveAttribute(
			"data-source",
			"demo",
		);
		await page.goto("/library");
		await page.getByRole("button", { name: "Try the demo" }).click();
		await expect(word(page)).toHaveText("Welcome");
		const kept = await libraryDocuments(page);
		expect(kept.map((doc) => [doc.title, doc.source])).toEqual([
			[DEMO_TITLE, "demo"],
		]);
	});

	test("never redirects, and with nothing kept offers no Continue link", async ({
		page,
	}) => {
		await page.goto("/");
		await expect(demo(page)).toBeVisible();
		await page.waitForTimeout(800);
		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByRole("link", { name: /^Continue / })).toHaveCount(0);
	});

	test("shows one Continue link to the Library's latest document", async ({
		page,
	}) => {
		await keep(page, `Older text\n\n${"old ".repeat(80)}`);
		await keep(page, TITLED);
		await page.goto("/");
		const link = page.getByRole("link", { name: /^Continue / });
		await expect(link).toHaveCount(1);
		await expect(link).toHaveAccessibleName("Continue Heading words");
		await expect(page).toHaveURL(/\/$/);
		await link.click();
		await expect(page).toHaveURL(/\/reader$/);
		await expect(word(page)).toHaveText("Heading");
	});

	test("the Continue link opens its document after New text", async ({
		page,
	}) => {
		await keep(page, TITLED);
		await page.getByRole("button", { name: "New text", exact: true }).click();
		await page.goto("/");
		await page.getByRole("link", { name: "Continue Heading words" }).click();
		await expect(word(page)).toHaveText("Heading");
	});
});

test.describe("the live word demo", () => {
	test("loops a sample, silently", async ({ page }) => {
		await page.addInitScript(() => {
			const state = { contexts: 0, spoken: 0 };
			Object.assign(window, { sound: state });
			const Real = window.AudioContext;
			window.AudioContext = class extends Real {
				constructor(options?: AudioContextOptions) {
					super(options);
					state.contexts++;
				}
			};
			const synth = window.speechSynthesis;
			if (synth) {
				synth.speak = () => {
					state.spoken++;
				};
			}
		});
		await page.goto("/");
		await expect(demoWord(page)).toHaveText(/\S/);
		const first = (await demoWord(page).textContent()) ?? "";
		const seen: string[] = [first];
		await expect
			.poll(
				async () => {
					const now = (await demoWord(page).textContent()) ?? "";
					if (now !== seen.at(-1)) seen.push(now);
					// It moved on, and came back round to its first word.
					return seen.length > 2 && seen.lastIndexOf(first) > 0;
				},
				{ timeout: 20_000, intervals: [40] },
			)
			.toBe(true);
		expect(
			await page.evaluate(() => (window as unknown as { sound: object }).sound),
		).toEqual({ contexts: 0, spoken: 0 });
	});

	// The home page and the search pages each draw their own.
	for (const path of ["/", "/pdf-speed-reader"]) {
		test(`${path} shows a still word, and no Pause, under reduced motion`, async ({
			page,
		}) => {
			await page.emulateMedia({ reducedMotion: "reduce" });
			await openHydrated(page, path);
			await expect(demoWord(page)).toHaveText(/\S/);
			const first = await demoWord(page).textContent();
			await page.waitForTimeout(1500);
			await expect(demoWord(page)).toHaveText(first ?? "");
			await expect(
				demo(page).getByRole("button", { name: /pause|play|resume/i }),
			).toHaveCount(0);
		});

		test(`${path} can be paused`, async ({ page }) => {
			await openHydrated(page, path);
			await demo(page)
				.getByRole("button", { name: /^Pause( demo)?$/ })
				.click();
			const held = await demoWord(page).textContent();
			await page.waitForTimeout(800);
			await expect(demoWord(page)).toHaveText(held ?? "");
			await demo(page)
				.getByRole("button", { name: /^(Resume|Play demo)$/ })
				.click();
			await expect(demoWord(page)).not.toHaveText(held ?? "", {
				timeout: 4000,
			});
		});

		for (const width of [390, 1440]) {
			test(`${path} keeps the pivot letter on its centre line at ${width}px`, async ({
				page,
			}) => {
				await page.emulateMedia({ reducedMotion: "reduce" });
				await page.setViewportSize({ width, height: 844 });
				await page.goto(path);
				await expect(demoWord(page)).toHaveText(/\S/);
				await page.evaluate(() => document.fonts.ready);
				const off = await demo(page).evaluate((node) => {
					const stage = (
						node.querySelector('[data-testid="demo-stage"]') as HTMLElement
					).getBoundingClientRect();
					const pivot = (
						node.querySelector('[data-part="pivot"]') as HTMLElement
					).getBoundingClientRect();
					return pivot.x + pivot.width / 2 - (stage.x + stage.width / 2);
				});
				expect(Math.abs(off)).toBeLessThanOrEqual(2);
			});
		}
	}

	test("a click on the home page's word pauses it too", async ({ page }) => {
		await openHydrated(page, "/");
		await page
			.getByRole("button", { name: "Pause speed demonstration" })
			.click();
		await expect(
			demo(page).getByRole("button", { name: "Resume", exact: true }),
		).toBeVisible();
	});

	for (const path of PASTE_PAGES) {
		test(`${path} shows it above the paste box, which stays on a phone's first screen`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 390, height: 844 });
			await page.goto(path);
			await page.evaluate(() => document.fonts.ready);
			const live = await demo(page).boundingBox();
			const box = await textbox(page).boundingBox();
			expect(box && live).toBeTruthy();
			if (!box || !live) return;
			expect(live.y + live.height).toBeLessThanOrEqual(box.y);
			expect(box.y).toBeLessThan(844);
		});
	}

	for (const width of [390, 1440]) {
		test(`/ puts the paste box before the demo in one column at ${width}px`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 844 });
			await openHydrated(page, "/");
			await page.evaluate(() => document.fonts.ready);
			const live = await demo(page).boundingBox();
			const box = await page.getByTestId("paste-box").boundingBox();
			expect(box && live).toBeTruthy();
			if (!box || !live) return;
			expect(box.y + box.height).toBeLessThanOrEqual(live.y);
			expect(box.x).toBeGreaterThanOrEqual(live.x);
			expect(box.x + box.width).toBeLessThanOrEqual(live.x + live.width);
			if (width === 390) expect(box.y + box.height).toBeLessThanOrEqual(844);
		});
	}

	test("/ lets you tab from the paste box to Pause before the speeds", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		await page.getByRole("button", { name: "Try the demo" }).focus();
		await page.keyboard.press("Tab");
		await expect(
			demo(page).getByRole("button", { name: "Pause speed demonstration" }),
		).toBeFocused();
		await page.keyboard.press("Enter");
		await page.keyboard.press("Tab");
		await expect(
			demo(page).getByRole("button", { name: "Resume", exact: true }),
		).toBeFocused();
		for (const speed of ["250", "450", "650", "900 WPM"]) {
			await page.keyboard.press("Tab");
			await expect(
				demo(page).getByRole("button", { name: speed, exact: true }),
			).toBeFocused();
		}
	});

	test("/ holds still when the reader asks for less motion while it plays", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		const controls = demo(page).getByRole("button", { name: /pause|resume/i });
		await expect(controls).not.toHaveCount(0);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await expect(controls).toHaveCount(0);
		const held = await demoWord(page).textContent();
		await page.waitForTimeout(800);
		await expect(demoWord(page)).toHaveText(held ?? "");
		await page.emulateMedia({ reducedMotion: "no-preference" });
		await expect(demoWord(page)).not.toHaveText(held ?? "", { timeout: 4000 });
	});

	for (const path of ["/", "/pdf-speed-reader"]) {
		test(`${path} shows a still word and its copy without JavaScript`, async ({
			browser,
		}) => {
			const context = await browser.newContext({ javaScriptEnabled: false });
			const page = await context.newPage();
			await page.goto(path);
			await expect(demoWord(page)).toHaveText(/\S/);
			await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
			// Nothing plays yet, so nothing offers to pause it.
			await expect(
				demo(page).getByRole("button", { name: /pause|play|resume/i }),
			).toHaveCount(0);
			// The box cannot work yet, so it does not pretend to: nothing reloads the page.
			await expect(
				page.getByRole("button", { name: "Start", exact: true }),
			).toBeDisabled();
			await context.close();
		});
	}

	test("a file chosen before the page is ready still opens", async ({
		page,
	}) => {
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route("**/_app/immutable/**/*.js", async (route) => {
			await held;
			await route.continue();
		});
		await page.goto("/", { waitUntil: "commit" });
		await page.locator('input[type="file"]').setInputFiles({
			name: "early.txt",
			mimeType: "text/plain",
			buffer: Buffer.from(TEXT),
		});
		release();
		await expect(page).toHaveURL(/\/reader$/);
		await expect(word(page)).toHaveText("word1");
	});
});

for (const width of [390, 1440]) {
	for (const scheme of ["light", "dark"] as const) {
		for (const path of ["/", "/library"]) {
			test(`axe passes on ${path} at ${width}px in ${scheme}`, async ({
				page,
			}) => {
				await page.emulateMedia({ colorScheme: scheme });
				await page.setViewportSize({ width, height: 900 });
				// With a document, so that the cards and the Continue link are on the page.
				await keep(page, TITLED);
				await page.goto(path);
				if (path === "/")
					await expect(
						page.getByRole("link", { name: /^Continue / }),
					).toBeVisible();
				else await expect(card(page, "Heading words")).toHaveCount(1);
				await page.evaluate(() => document.fonts.ready);
				await settled(page);
				const results = await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
					.analyze();
				expect(results.violations).toEqual([]);
				const overflow = await page.evaluate(
					() =>
						document.documentElement.scrollWidth -
						document.documentElement.clientWidth,
				);
				expect(overflow).toBeLessThanOrEqual(0);
			});
		}

		test(`axe passes on the empty Library at ${width}px in ${scheme}`, async ({
			page,
		}) => {
			await page.emulateMedia({ colorScheme: scheme });
			await page.setViewportSize({ width, height: 900 });
			await page.goto("/library");
			await expect(page.getByTestId("library-empty")).toBeVisible();
			await page.evaluate(() => document.fonts.ready);
			await settled(page);
			const results = await new AxeBuilder({ page })
				.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
				.analyze();
			expect(results.violations).toEqual([]);
		});
	}
}
