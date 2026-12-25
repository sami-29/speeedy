import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { asTable } from "./library-view.ts";
import { settled } from "./motion.ts";

// Fifty sentences of ten words, each opening with a word of its own, ten to a paragraph:
// the word the reader shows tells which sentence the Position landed on.
const sentence = (k: number) =>
	`Word${k} is the first of ten plain words in line.`;
const paragraph = (p: number) =>
	Array.from({ length: 10 }, (_, i) => sentence(p * 10 + i + 1)).join(" ");
const ESSAY = [0, 1, 2, 3].map(paragraph).join("\n\n");
const SHORT = "A short old note.\n\nIt has two paragraphs.";

const legacy = {
	documents: [
		{
			id: "doc-essay",
			title: "The Old Essay",
			text: ESSAY,
			wordCount: 400,
			savedAt: "2026-03-01T10:00:00.000Z",
			// The eighth word of sentence 24: the Position lands on its first word.
			resumeWordIndex: 237,
			completionPercent: 59,
		},
		{
			id: "doc-note",
			title: "A Short Note",
			text: SHORT,
			wordCount: 8,
			savedAt: "2026-02-01T10:00:00.000Z",
			resumeWordIndex: 0,
			completionPercent: 0,
		},
	],
	profile: {
		id: "profile-1",
		displayName: "Reader",
		goals: { type: "minutes", target: 20 },
		totalWordsRead: 98_765,
		currentStreak: 9,
		bestStreak: 30,
		sessions: [],
		settings: { wpm: 150, chunkSize: 2, theme: "dark", smartSpeed: true },
	},
	lastDocumentId: "doc-essay",
};

/** A 1.x reader's browser: `speeedy-db` as 1.x built it, on the same origin as 2.0. */
async function seed1x(page: Page, data = legacy) {
	// Any page of the site will do; this one runs none of the app.
	await page.goto("/robots.txt");
	await page.evaluate(async (seed) => {
		await new Promise<void>((done, fail) => {
			const open = indexedDB.open("speeedy-db", 2);
			open.onupgradeneeded = () => {
				open.result.createObjectStore("profile");
				open.result.createObjectStore("documents", { keyPath: "id" });
			};
			open.onerror = () => fail(open.error);
			open.onsuccess = () => {
				const tx = open.result.transaction(
					["profile", "documents"],
					"readwrite",
				);
				tx.objectStore("profile").put(seed.profile, "user-profile");
				for (const row of seed.documents) tx.objectStore("documents").put(row);
				tx.oncomplete = () => {
					open.result.close();
					done();
				};
				tx.onerror = () => fail(tx.error);
			};
		});
		localStorage.setItem("speeedy:last-doc-id", seed.lastDocumentId);
	}, data);
}

const readLegacy = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<{
				version: number;
				documents: unknown[];
				profile: unknown[];
			}>((done, fail) => {
				const open = indexedDB.open("speeedy-db");
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction(["profile", "documents"], "readonly");
					const documents = tx.objectStore("documents").getAll();
					const profile = tx.objectStore("profile").getAll();
					tx.oncomplete = () => {
						db.close();
						done({
							version: db.version,
							documents: documents.result,
							profile: profile.result,
						});
					};
				};
			}),
	);

const noticeOf = (page: Page) =>
	page.getByRole("region", { name: "Speeedy 2.0" });

test.beforeEach(async ({ page }) => {
	await asTable(page);
});

test.describe("a returning 1.x reader", () => {
	for (const [theme, appearance, ground] of [
		["light", "Light", "rgb(243, 243, 248)"],
		["dark", "Dark", "rgb(26, 32, 39)"],
		["system", "Match system", "rgb(26, 32, 39)"],
	] as const) {
		test(`keeps the 1.x ${theme} setting in Speeedy`, async ({ page }) => {
			await page.emulateMedia({
				colorScheme: theme === "dark" ? "light" : "dark",
			});
			await seed1x(page, {
				...legacy,
				profile: {
					...legacy.profile,
					settings: { ...legacy.profile.settings, theme },
				},
			});
			await page.goto("/library");
			await expect(noticeOf(page)).toBeVisible();
			await page.getByRole("button", { name: "Theme", exact: true }).click();
			await expect(page.getByRole("radio", { name: "Speeedy" })).toBeChecked();
			await expect(
				page.getByRole("radio", { name: appearance, exact: true }),
			).toBeChecked();
			await expect(page.locator("html")).toHaveCSS("background-color", ground);
		});
	}

	test("finds the Library, the place in each document and the settings on the first load", async ({
		page,
	}) => {
		await seed1x(page);
		await page.goto("/");
		await expect(noticeOf(page)).toBeVisible();

		await page.goto("/library");
		await expect(
			page.getByRole("row").filter({ hasText: "The Old Essay" }),
		).toBeVisible();
		await expect(
			page.getByRole("row").filter({ hasText: "A Short Note" }),
		).toBeVisible();

		// /reader opens the last 1.x document at its Position: the start of sentence 24, which opens with its own capital.
		await page.goto("/reader");
		await expect(page.getByTestId("word")).toHaveText(/^Word24 /);

		// The settings carried over are the ones 2.0 reads on this device.
		const prefs = await page.evaluate(() => ({
			reader: JSON.parse(localStorage.getItem("speeedy.reader") ?? "{}"),
			appearance: localStorage.getItem("speeedy.appearance"),
		}));
		expect(prefs.reader).toMatchObject({
			wpm: 150,
			chunkSize: 2,
			smartSpeed: true,
		});
		expect(prefs.appearance).toBe("dark");
	});

	test("leaves the 1.x database exactly as it was", async ({ page }) => {
		await seed1x(page);
		const before = await readLegacy(page);
		await page.goto("/");
		await expect(noticeOf(page)).toBeVisible();
		await page.goto("/library");
		await expect(
			page.getByRole("row").filter({ hasText: "The Old Essay" }),
		).toBeVisible();
		await page.goto("/robots.txt");
		expect(await readLegacy(page)).toEqual(before);
		expect(before.version).toBe(2);
	});

	test("imports once: a document deleted in 2.0 does not come back", async ({
		page,
	}) => {
		await seed1x(page);
		await page.goto("/library");
		const row = page.getByRole("row").filter({ hasText: "A Short Note" });
		await expect(row).toBeVisible();
		await page.getByRole("button", { name: "Delete A Short Note" }).click();
		await expect(row).toHaveCount(0);
		await page.reload();
		await expect(
			page.getByRole("row").filter({ hasText: "The Old Essay" }),
		).toBeVisible();
		await expect(
			page.getByRole("row").filter({ hasText: "A Short Note" }),
		).toHaveCount(0);
	});
});

test.describe("the 2.0 notice", () => {
	test("says what 2.0 keeps and what stays free, repeats the privacy line, and links to /classic", async ({
		page,
	}) => {
		await seed1x(page);
		await page.goto("/");
		const notice = noticeOf(page);
		await expect(notice).toBeVisible();
		await expect(notice).toContainText(
			"What has been free in Speeedy 2.0 stays free.",
		);
		await expect(notice).toContainText("You never need an account to read.");
		await expect(notice).toContainText(
			"Your documents stay on your device. Speeedy never sees them.",
		);
		await expect(notice).toContainText(
			"No cookies, unless you sign in. No ad trackers.",
		);
		await expect(
			notice.getByRole("link", { name: "See the full list of events" }),
		).toHaveAttribute("href", "/privacy/events");
		const classic = notice.getByRole("link", { name: "Speeedy Classic" });
		await expect(classic).toHaveAttribute("href", /\/classic\/?$/);
		// /classic is not part of this app: the link is a full page load, never a client route.
		await expect(classic).toHaveAttribute("data-sveltekit-reload", /.*/);
	});

	test("is dismissed for good", async ({ page }) => {
		await seed1x(page);
		await page.goto("/");
		await noticeOf(page).getByRole("button", { name: "Got it" }).click();
		await expect(noticeOf(page)).toHaveCount(0);

		await page.reload();
		await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
		await expect(noticeOf(page)).toHaveCount(0);
		await page.goto("/library");
		await expect(
			page.getByRole("row").filter({ hasText: "The Old Essay" }),
		).toBeVisible();
		await expect(noticeOf(page)).toHaveCount(0);
	});

	test("stays until it is dismissed, on every page", async ({ page }) => {
		await seed1x(page);
		await page.goto("/library");
		await expect(noticeOf(page)).toBeVisible();
		await page.goto("/stats");
		await expect(noticeOf(page)).toBeVisible();
	});

	test("is not shown to a reader with no 1.x data", async ({ page }) => {
		await page.goto("/");
		await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
		await expect(noticeOf(page)).toHaveCount(0);
		await page.goto("/library");
		await expect(noticeOf(page)).toHaveCount(0);
	});

	test("has no accessibility violations, on a phone or a desktop", async ({
		page,
	}) => {
		await seed1x(page);
		for (const size of [
			{ width: 390, height: 844 },
			{ width: 1440, height: 900 },
		]) {
			await page.setViewportSize(size);
			await page.goto("/");
			await expect(noticeOf(page)).toBeVisible();
			await settled(page);
			const results = await new AxeBuilder({ page }).analyze();
			expect(results.violations).toEqual([]);
		}
	});
});
