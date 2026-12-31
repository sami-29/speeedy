import { expect, type Page, test } from "@playwright/test";
import { asTable } from "./library-view.ts";
import { settings } from "./settings-panel.ts";

// A paste in the reader opens its text in place of the one being read, and Undo goes back to
// that one where the reader left it (ticket 155).

const words = (name: string) =>
	`${name} ${Array.from({ length: 120 }, (_, i) => `w${i}`).join(" ")}.`;
const NOVEL = words("Novel");
const ESSAY = words("Essay");
const MEMO = words("Memo");
const LINK = "https://example.com/an-article";

const word = (page: Page) => page.getByTestId("word");
const speed = (page: Page) => page.getByTestId("wpm");
const notice = (page: Page) => page.getByTestId("paste-notice");

/** Pastes a text in the Library, which opens it paused in the reader. */
async function start(page: Page, text: string) {
	await page.goto("/library");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(word(page)).toHaveText(/\S/);
}

/** A paste on the reader itself, not in a field. */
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

test.beforeEach(async ({ page }) => {
	await asTable(page);
});

test("a paste opens its text, and Undo goes back and takes it out of the Library", async ({
	page,
}) => {
	await start(page, NOVEL);
	// This text's own speed, and a place in it.
	const slider = page.getByRole("slider", { name: "Reading speed" });
	await slider.focus();
	for (let i = 0; i < 5; i++) await slider.press("ArrowUp");
	await expect(speed(page)).toHaveText("300 WPM");
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(word(page)).not.toHaveText("Novel", { timeout: 4000 });
	await page.getByRole("button", { name: "Pause" }).click();
	const left = (await word(page).textContent()) ?? "";
	expect(left).toMatch(/^w\d+$/);

	// Pasted while paused: the new text opens at its start, at the Usual Speed, and waits.
	await pasteOnPage(page, ESSAY);
	await expect(word(page)).toHaveText("Essay");
	await expect(speed(page)).toHaveText("250 WPM");
	await expect(notice(page)).toContainText("Opened the text you pasted");
	await expect(page.getByTestId("paste-status")).toHaveText(
		/Opened the text you pasted/,
	);
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();

	// Undo: the earlier text, where it was left, paused, at its own speed.
	await notice(page).getByRole("button", { name: "Undo" }).click();
	await expect(word(page)).toHaveText(left);
	await expect(speed(page)).toHaveText("300 WPM");
	await expect(notice(page)).toBeHidden();
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();

	// Pasting the text already open does nothing.
	await pasteOnPage(page, NOVEL);
	await page.waitForTimeout(500);
	await expect(word(page)).toHaveText(left);
	await expect(notice(page)).toBeHidden();

	// A paste, then Play: the notice goes, and the pasted text stays.
	await pasteOnPage(page, MEMO);
	await expect(word(page)).toHaveText("Memo");
	await expect(notice(page)).toBeVisible();
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await expect(notice(page)).toBeHidden();

	// The Undone paste left the Library; the earlier text and the one played stay.
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await expect(page).toHaveURL(/\/library/);
	const row = (title: string) =>
		page.getByRole("row").filter({ hasText: title });
	await expect(row("Novel")).toHaveCount(1);
	await expect(row("Memo")).toHaveCount(1);
	await expect(row("Essay")).toHaveCount(0);
});

test("a setting changed after a paste stays changed after Undo", async ({
	page,
}) => {
	await start(page, NOVEL);
	await pasteOnPage(page, ESSAY);
	await expect(notice(page)).toBeVisible();
	const panel = await settings(page);
	const peripheral = panel.getByRole("checkbox", {
		name: "Peripheral context",
	});
	await expect(peripheral).not.toBeChecked();
	await peripheral.check();
	await page.keyboard.press("Escape");
	await notice(page).getByRole("button", { name: "Undo" }).click();
	await expect(word(page)).toHaveText("Novel");
	await expect(
		(await settings(page)).getByRole("checkbox", {
			name: "Peripheral context",
		}),
	).toBeChecked();
});

test("a pasted text that can't be prepared leaves the Library and the reading alone", async ({
	page,
}) => {
	// The Timeline worker refuses any text with this word in it.
	await page.addInitScript(() => {
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (
			this: Worker,
			message: unknown,
			...rest: unknown[]
		) {
			const request = message as { kind?: string; id?: number };
			if (
				request?.kind === "build" &&
				JSON.stringify(message).includes("Unbuildable")
			) {
				queueMicrotask(() =>
					this.dispatchEvent(
						new MessageEvent("message", {
							data: { kind: "failed", id: request.id, error: "refused" },
						}),
					),
				);
				return;
			}
			return (post as (...args: unknown[]) => void).call(
				this,
				message,
				...rest,
			);
		};
	});
	await start(page, NOVEL);
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await pasteOnPage(page, words("Unbuildable"));
	await expect(page.getByTestId("paste-error")).toContainText(
		"Speeedy could not prepare that text for reading.",
	);
	// Still reading the earlier text.
	await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
	await page.getByRole("button", { name: "Pause" }).click();
	await page.getByRole("button", { name: "New text", exact: true }).click();
	await expect(page).toHaveURL(/\/library/);
	await expect(page.getByRole("row").filter({ hasText: "Novel" })).toHaveCount(
		1,
	);
	await expect(
		page.getByRole("row").filter({ hasText: "Unbuildable" }),
	).toHaveCount(0);
});

test("an Undo that can't take the pasted text out of the Library says so", async ({
	page,
}) => {
	await start(page, NOVEL);
	await pasteOnPage(page, ESSAY);
	await expect(notice(page)).toBeVisible();
	// The Library stops taking deletes.
	await page.evaluate(() => {
		IDBObjectStore.prototype.delete = () => {
			throw new DOMException("Refused", "UnknownError");
		};
	});
	await notice(page).getByRole("button", { name: "Undo" }).click();
	await expect(word(page)).toHaveText("Novel");
	await expect(page.getByTestId("paste-error")).toContainText(
		"Speeedy could not take the pasted text out of the Library.",
	);
	await expect(page.getByTestId("paste-status")).toHaveText(
		/could not take the pasted text out/,
	);
});

test("a link pasted in the reader says so and leaves the open text alone", async ({
	page,
}) => {
	await start(page, NOVEL);
	await pasteOnPage(page, LINK);
	await expect(page.getByTestId("paste-error")).toContainText(
		"Speeedy can't open links.",
	);
	await expect(word(page)).toHaveText("Novel");
	await expect(notice(page)).toBeHidden();
	await page.reload();
	await expect(word(page)).toHaveText("Novel");
});
