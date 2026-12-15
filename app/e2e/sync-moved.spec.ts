import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { fakeApi } from "./fake-api.ts";

// Ticket 54: when Sync moves the open document's Position (read further on another device),
// the reader says so and can go back. The Worker does not run under `vite preview`, so the
// test answers `/api/sync/*` with an account that holds this very document, read further.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const TEXT = [
	"Alpha starts the first paragraph of this text.",
	"Bravo carries the second paragraph along.",
	"Charlie opens the third paragraph near the end.",
].join("\n\n");

type Record = {
	id: string;
	contentHash: string;
	language: string;
	title: string;
	titleChangedAt: number;
	languageOverride: string | null;
	languageOverrideChangedAt: number;
};

test("a Position moved by Sync is told, and Go back returns to where this device was", async ({
	page,
}) => {
	// The document is read here first, with Sync off.
	await fakeApi(page, "/api/sync/consent", [
		200,
		{ sync: false, consent: null, account: "acct-1" },
	]);
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(page.getByTestId("word")).toHaveText("Alpha");

	const record = await page.evaluate(
		() =>
			new Promise<Record>((resolve, reject) => {
				const open = indexedDB.open("speeedy-library");
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const all = open.result
						.transaction("documents")
						.objectStore("documents")
						.getAll();
					all.onsuccess = () => resolve(all.result[0] as Record);
					all.onerror = () => reject(all.error);
				};
			}),
	);

	// The account holds it too, read to the third paragraph on another device just now: later
	// than this device's last save, earlier than "Go back".
	const readElsewhere = Date.now();
	await page.unrouteAll();
	await fakeApi(page, "/api/sync/consent", [
		200,
		{ sync: true, consent: "on", account: "acct-1" },
	]);
	await fakeApi(page, "/api/sync/pull", [
		200,
		{
			generation: "gen-1",
			documents: [
				{
					id: record.id,
					contentHash: record.contentHash,
					language: record.language,
					title: record.title,
					titleChangedAt: record.titleChangedAt,
					languageOverride: record.languageOverride,
					languageOverrideChangedAt: record.languageOverrideChangedAt,
					position: { block: 2, offset: 0 },
					progress: 0.7,
					positionChangedAt: readElsewhere,
				},
			],
			tombstones: [],
			sessions: [],
			settings: {},
			dailyGoalChanges: [],
			trainingResults: [],
			cursor: "gen-1.1",
			reset: false,
			hasMore: false,
			usedBytes: 0,
			account: "acct-1",
		},
	]);
	await fakeApi(page, "/api/sync/push", [
		200,
		{ cursor: "gen-1.2", refused: [] },
	]);

	await page.reload();
	const notice = page.getByTestId("sync-moved");
	await expect(notice).toContainText(
		"Moved to where you left off on another device",
	);
	await expect(page.getByTestId("word")).toHaveText("Charlie");
	const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	expect(results.violations).toEqual([]);

	await notice.getByRole("button", { name: "Go back" }).click();
	await expect(notice).toBeHidden();
	await expect(page.getByTestId("word")).toHaveText("Alpha");
});
