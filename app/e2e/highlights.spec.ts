import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { asTable } from "./library-view.ts";
import { stubSpeech } from "./speech-stub.ts";
import { tapWord } from "./tap-word.ts";
import { chooseTheme } from "./theme.ts";

// Ticket #175: Mark a passage — Highlights.
// Covers sentence marking (button, H key, Command Palette) in every Reading Mode while paused,
// selection marking in paused full text without breaking plain-tap Cursor movement, overlap
// joining, delete + Undo with focus preservation, persistence, document delete/Undo, Theme
// highlight colour + WCAG AA + non-colour screen-reader semantics, and privacy-safe telemetry.

const PASSAGE = [
	"First sentence opens the quiet room.",
	"Second sentence holds the quick brown fox.",
	"Third sentence closes the afternoon walk.",
	"Fourth sentence brings a calm evening.",
].join(" ");

type Sent = { event: string; properties: Record<string, unknown> };

async function captureEvents(page: Page): Promise<Sent[]> {
	const events: Sent[] = [];
	await page.route("**/api/e", async (route) => {
		const body = route.request().postDataJSON() as { events: Sent[] };
		events.push(...body.events);
		await route.fulfill({ status: 204 });
	});
	return events;
}

const modeButton = (page: Page, name: string) =>
	page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name, exact: true });

async function openText(page: Page, text: string = PASSAGE) {
	await page.goto("/library");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

/** Selects text from the start of `fromWord` to the end of `toWord` inside `pane`. */
async function selectWords(
	pane: Locator,
	fromWord: string,
	toWord: string,
): Promise<void> {
	await pane.evaluate(
		(root, [from, to]) => {
			const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			let startNode: Text | null = null;
			let startOffset = 0;
			let endNode: Text | null = null;
			let endOffset = 0;
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				const textNode = n as Text;
				const content = textNode.textContent ?? "";
				if (!startNode) {
					const idx = content.indexOf(from);
					if (idx >= 0) {
						startNode = textNode;
						startOffset = idx;
					}
				}
				const endIdx = content.indexOf(to);
				if (endIdx >= 0) {
					endNode = textNode;
					endOffset = endIdx + to.length;
				}
			}
			if (!startNode || !endNode) {
				throw new Error(`Could not locate "${from}".."${to}"`);
			}
			const range = document.createRange();
			range.setStart(startNode, startOffset);
			range.setEnd(endNode, endOffset);
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
			document.dispatchEvent(new Event("selectionchange"));
		},
		[fromWord, toWord] as const,
	);
}

test.beforeEach(async ({ page }) => {
	await asTable(page);
});

test("marks the current sentence with H and button in every Reading Mode only while paused, and persists", async ({
	page,
}) => {
	await stubSpeech(page);
	const events = await captureEvents(page);
	await openText(page);

	const highlightBtn = page.getByTestId("highlight-button");
	await expect(highlightBtn).toBeVisible();

	// Shortcuts modal lists H.
	await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
	const shortcutList = page.getByRole("list", { name: "Keyboard shortcuts" });
	await expect(shortcutList).toContainText("Highlight current sentence");
	await expect(shortcutList.locator("kbd", { hasText: /^H$/ })).toHaveCount(1);
	await page.keyboard.press("Escape");

	// While playing, Highlight button is hidden and pressing H does nothing.
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(highlightBtn).toBeHidden();
	await page.evaluate(() =>
		(document.activeElement as HTMLElement | null)?.blur(),
	);
	await page.keyboard.press("h");
	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(highlightBtn).toBeVisible();
	await expect(highlightBtn).toHaveAttribute("aria-pressed", "false");

	// Pause at sentence 1 in RSVP and press H.
	await page.getByRole("slider", { name: "Reading progress" }).focus();
	await page.keyboard.press("Home");
	await page.evaluate(() =>
		(document.activeElement as HTMLElement | null)?.blur(),
	);
	await page.keyboard.press("h");
	await expect(page.getByTestId("highlight-notice")).toContainText(
		"Highlighted.",
	);
	await expect(highlightBtn).toHaveAttribute("aria-pressed", "true");

	// Switch to Pacer: sentence 1 is rendered inside <mark> with non-colour screen-reader cues.
	await modeButton(page, "Pacer").click();
	const pacer = page.getByTestId("pacer");
	const marks = pacer.locator("mark[data-highlight]");
	await expect(marks).toHaveCount(1);
	await expect(marks.first()).toHaveText(
		"First sentence opens the quiet room.",
	);
	await expect(marks.first()).toHaveAttribute(
		"data-highlight-start",
		/Highlight start/,
	);
	await expect(marks.first()).toHaveAttribute(
		"data-highlight-end",
		/highlight end/,
	);

	// Skip to sentence 2 in Pacer and mark via the Highlight button.
	await page.evaluate(() =>
		(document.activeElement as HTMLElement | null)?.blur(),
	);
	await page.keyboard.press("ArrowRight");
	await highlightBtn.click();
	await expect(marks).toHaveCount(2);
	await expect(marks.nth(1)).toHaveText(
		"Second sentence holds the quick brown fox.",
	);

	// Switch to Ticker, skip to sentence 3, and press H while paused.
	await modeButton(page, "Ticker").click();
	await page.evaluate(() =>
		(document.activeElement as HTMLElement | null)?.blur(),
	);
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("h");
	await expect(page.getByTestId("highlight-notice")).toContainText(
		"Highlighted.",
	);

	// Switch to Listen, skip to sentence 4, and mark via Command Palette while paused.
	await modeButton(page, "Listen").click();
	await expect(
		page.getByTestId("listen").locator("mark[data-highlight]"),
	).toHaveCount(3);
	await page.evaluate(() =>
		(document.activeElement as HTMLElement | null)?.blur(),
	);
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("/");
	const dialog = page.getByRole("dialog", { name: "Command Palette" });
	await expect(dialog).toBeVisible();
	await dialog.getByRole("combobox").fill("highlight current");
	await dialog
		.getByRole("option", { name: /Highlight current sentence/ })
		.click();
	await expect(
		page.getByTestId("listen").locator("mark[data-highlight]"),
	).toHaveCount(4);

	// Reload: all 4 Highlights persist in their dedicated IndexedDB database.
	await page.reload();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await modeButton(page, "Pacer").click();
	await expect(
		page.getByTestId("pacer").locator("mark[data-highlight]"),
	).toHaveCount(4);

	// Verify highlight_made telemetry carries no passage text, title, or PII.
	await expect
		.poll(() => events.filter((e) => e.event === "highlight_made").length, {
			timeout: 10_000,
		})
		.toBeGreaterThanOrEqual(1);
	const hlEvents = events.filter((e) => e.event === "highlight_made");
	for (const sent of hlEvents) {
		const nonExpKeys = Object.keys(sent.properties).filter(
			(k) => !k.startsWith("exp_"),
		);
		expect(nonExpKeys).toEqual([]);
	}
	expect(JSON.stringify(hlEvents)).not.toMatch(/quiet room|brown fox/i);
});

test("Command Palette hides Highlight while playing", async ({ page }) => {
	await openText(page);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await page.evaluate(() =>
		(document.activeElement as HTMLElement | null)?.blur(),
	);
	await page.keyboard.press("/");
	const dialog = page.getByRole("dialog", { name: "Command Palette" });
	await expect(dialog).toBeVisible();
	await dialog.getByRole("combobox").fill("highlight");
	await expect(dialog.getByRole("option", { name: /Highlight/ })).toHaveCount(
		0,
	);
	await page.keyboard.press("Escape");
});

test("marks a selection in paused full text, keeps plain-tap Cursor movement, and joins overlaps", async ({
	page,
}) => {
	await openText(page);
	await modeButton(page, "Pacer").click();
	const pacer = page.getByTestId("pacer");
	await expect(pacer).toBeVisible();

	// Select "quick brown fox" in sentence 2 and highlight it.
	await selectWords(pacer, "quick", "fox.");
	const markSelectionBtn = page.getByTestId("highlight-selection");
	await expect(markSelectionBtn).toBeVisible();
	await markSelectionBtn.click();

	const marks = pacer.locator("mark[data-highlight]");
	await expect(marks).toHaveCount(1);
	await expect(marks.first()).toHaveText("quick brown fox.");

	// Plain tap on a word in sentence 3 still moves the Cursor there.
	await tapWord(page, pacer, "afternoon");
	await expect(pacer.locator('[data-state="now"]').first()).toHaveText(
		"afternoon",
	);

	// Tap a word in sentence 2 ("Second") and press H to highlight the whole sentence:
	// it overlaps "quick brown fox." and joins them into one Highlight.
	await tapWord(page, pacer, "Second");
	await expect(pacer.locator('[data-state="now"]').first()).toHaveText(
		"Second",
	);
	await page.evaluate(() =>
		(document.activeElement as HTMLElement | null)?.blur(),
	);
	await page.keyboard.press("h");
	await expect(page.getByTestId("highlight-notice")).toContainText(
		"Joined with existing highlight.",
	);
	await expect(marks).toHaveCount(1);
	await expect(marks.first()).toHaveText(
		"Second sentence holds the quick brown fox.",
	);
});

test("delete Highlight has Undo and preserves keyboard focus on button removal", async ({
	page,
}) => {
	await openText(page);
	await modeButton(page, "Pacer").click();
	const pacer = page.getByTestId("pacer");
	await page.getByTestId("highlight-button").click();
	await expect(pacer.locator("mark[data-highlight]")).toHaveCount(1);

	// Focus Remove highlight and activate via keyboard: button leaves DOM, focus moves to Undo.
	const removeBtn = page.getByTestId("highlight-remove");
	await removeBtn.focus();
	await expect(removeBtn).toBeFocused();
	await page.keyboard.press("Enter");

	await expect(pacer.locator("mark[data-highlight]")).toHaveCount(0);
	const undoBtn = page.getByTestId("highlight-undo");
	await expect(undoBtn).toBeVisible();
	await expect(undoBtn).toBeFocused();

	// Activate Undo via keyboard: Highlight returns and focus moves cleanly off the removed Undo button.
	await page.keyboard.press("Enter");
	await expect(pacer.locator("mark[data-highlight]")).toHaveCount(1);
	await expect(undoBtn).toBeHidden();
	await expect(page.getByTestId("highlight-remove")).toBeFocused();
});

test("deleting a document removes its Highlights and Undo brings them back", async ({
	page,
}) => {
	await openText(page);
	await page.getByTestId("highlight-button").click();
	await modeButton(page, "Pacer").click();
	await expect(
		page.getByTestId("pacer").locator("mark[data-highlight]"),
	).toHaveCount(1);

	// Go to Library, delete the document, then click Undo.
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await expect(page).toHaveURL(/\/library/);
	const row = page.getByRole("row").filter({ hasText: "First sentence" });
	await expect(row).toHaveCount(1);
	await row.getByRole("button", { name: /^Delete / }).click();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(row).toHaveCount(1);

	// Reopen the restored document: its Highlight is still there.
	await row.getByRole("button", { name: /^Read / }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await modeButton(page, "Pacer").click();
	await expect(
		page.getByTestId("pacer").locator("mark[data-highlight]"),
	).toHaveCount(1);
});

test("Highlights follow Theme colours and pass WCAG AA axe checks in light and dark", async ({
	page,
}) => {
	await openText(page);
	await modeButton(page, "Pacer").click();
	await page.getByTestId("highlight-button").click();
	const mark = page
		.getByTestId("pacer")
		.locator("mark[data-highlight]")
		.first();
	await expect(mark).toBeVisible();

	for (const appearance of ["Light", "Dark"] as const) {
		await chooseTheme(page, { appearance });
		const bg = await mark.evaluate(
			(el) => getComputedStyle(el).backgroundColor,
		);
		expect(bg).not.toBe("rgba(0, 0, 0, 0)");
		const results = await new AxeBuilder({ page })
			.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
			.analyze();
		expect(results.violations).toEqual([]);
	}
});
