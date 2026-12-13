import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { type Answer, fakeApi } from "./fake-api.ts";

// Ticket 54: the Sync consent screen, once per Account after the first checkout, and First
// sync's one question. The Worker does not run under `vite preview`, so each test answers
// `/api/sync/*` itself and records what the page sent.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const EMPTY_ACCOUNT = {
	generation: "gen-1",
	documents: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
	cursor: "gen-1.0",
	reset: false,
	hasMore: false,
	usedBytes: 0,
};

/** Answers the Sync routes, and records each path the page asked for. */
async function fakeSync(
	page: Page,
	consent: Answer[],
	pull: unknown = EMPTY_ACCOUNT,
) {
	const calls: string[] = [];
	page.on("request", (request) => {
		const path = new URL(request.url()).pathname;
		if (path.startsWith("/api/sync/"))
			calls.push(`${request.method()} ${path}`);
	});
	const answers = await fakeApi(page, "/api/sync/consent", ...consent);
	await fakeApi(page, "/api/sync/pull", [200, pull]);
	await fakeApi(page, "/api/sync/push", [
		200,
		{ cursor: "gen-1.1", refused: [] },
	]);
	return { calls, answers };
}

const consentScreen = (page: Page) =>
	page.getByRole("dialog", { name: "Turn on Sync?" });

test.describe("the Sync consent screen (ticket 54)", () => {
	test("asks an Account with Plus that has not answered, and [Not now] keeps Sync off", async ({
		page,
	}) => {
		const { calls, answers } = await fakeSync(page, [
			[200, { sync: true, consent: null, account: "acct-1" }],
			[200, { consent: "off" }],
		]);
		await page.goto("/library");
		const screen = consentScreen(page);
		await expect(screen).toBeVisible();
		await expect(screen.getByRole("listitem")).toHaveText([
			"The text of synced documents is stored on Speeedy's servers in the EU. It's encrypted on disk but not end-to-end, so Speeedy could technically read it. We only use it for Sync.",
			"Your original files never leave this device.",
			"Your reading history shows what times of day you read.",
			"Any document can be kept on this device only. Sync holds up to 1 GB of text.",
			"Turn Sync off whenever you like on your account page, and the server copy is deleted.",
		]);
		const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
		expect(results.violations).toEqual([]);

		await screen.getByRole("button", { name: "Not now" }).click();
		await expect(screen).toBeHidden();
		expect(answers.at(-1)).toEqual({ consent: "off" });
		expect(calls).not.toContain("GET /api/sync/pull");
		expect(
			await page.evaluate(() => localStorage.getItem("speeedy.sync-cursor")),
		).toBeNull();
	});

	test("[Turn on Sync] saves the answer and starts Sync", async ({ page }) => {
		const { calls, answers } = await fakeSync(page, [
			[200, { sync: true, consent: null, account: "acct-1" }],
			[200, { consent: "on" }],
			[200, { sync: true, consent: "on", account: "acct-1" }],
		]);
		await page.goto("/library");
		await consentScreen(page)
			.getByRole("button", { name: "Turn on Sync" })
			.click();
		await expect(consentScreen(page)).toBeHidden();
		await expect.poll(() => calls).toContain("POST /api/sync/push");
		expect(answers).toContainEqual({ consent: "on" });
		expect(
			await page.evaluate(() => localStorage.getItem("speeedy.sync-cursor")),
		).toBe(JSON.stringify({ account: "acct-1", cursor: "gen-1.1" }));
	});

	test("asks nothing and syncs nothing for a reader who is signed out, on Free or said no", async ({
		page,
	}) => {
		for (const answer of [
			[401, { error: "signed_out" }],
			[200, { sync: false, consent: null, account: "acct-1" }],
			[200, { sync: true, consent: "off", account: "acct-1" }],
		] as Answer[]) {
			await page.unrouteAll();
			const { calls } = await fakeSync(page, [answer]);
			await page.goto("/library");
			await expect.poll(() => calls).toContain("GET /api/sync/consent");
			await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
			await expect(consentScreen(page)).toHaveCount(0);
			expect(calls).toEqual(["GET /api/sync/consent"]);
		}
	});
});

test.describe("First sync's question (ticket 54)", () => {
	test("asks once when this device and the account both hold documents, and sends the answer", async ({
		page,
	}) => {
		// A document on this device first, with Sync off.
		await fakeSync(page, [
			[200, { sync: false, consent: null, account: "acct-1" }],
		]);
		await page.goto("/reader");
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill("A document only this device holds, read before Sync was on.");
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page.getByTestId("word")).toHaveText(/\S/);

		await page.unrouteAll();
		const elsewhere = {
			id: "doc-elsewhere",
			contentHash: "a".repeat(64),
			language: "en",
			title: "Read on another device",
			titleChangedAt: 1,
			languageOverride: null,
			languageOverrideChangedAt: 0,
			position: { block: 0, offset: 0 },
			progress: 0,
			positionChangedAt: 1,
		};
		const { calls } = await fakeSync(
			page,
			[[200, { sync: true, consent: "on", account: "acct-1" }]],
			{ ...EMPTY_ACCOUNT, documents: [elsewhere] },
		);
		await page.goto("/library");
		const question = page.getByRole("dialog", {
			name: "This device has 1 document and reading history that aren't in your account",
		});
		await expect(question).toBeVisible();
		expect(calls).not.toContain("POST /api/sync/push");
		const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
		expect(results.violations).toEqual([]);

		await question
			.getByRole("button", { name: "Keep them on this device only" })
			.click();
		await expect(question).toBeHidden();
		await expect.poll(() => calls).toContain("POST /api/sync/push");
		// Kept on this device: nothing of it was announced or uploaded.
		expect(calls).not.toContain("POST /api/sync/announce");
	});
});

/** Reads the one document this device holds, as the Library stored it. */
const storedDocument = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<{ id: string; contentHash: string; deviceOnly: boolean }>(
				(resolve, reject) => {
					const open = indexedDB.open("speeedy-library");
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const all = open.result
							.transaction("documents")
							.objectStore("documents")
							.getAll();
						all.onsuccess = () => resolve(all.result[0]);
						all.onerror = () => reject(all.error);
					};
				},
			),
	);

/** Reads a document into this device's Library with Sync off. */
async function readHere(page: Page, text: string) {
	await fakeSync(page, [
		[200, { sync: false, consent: null, account: "acct-1" }],
	]);
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await page.unrouteAll();
}

test.describe("First sync on a device another Account synced on (review M3)", () => {
	test("asks even of an empty account, with Keep on this device only first", async ({
		page,
	}) => {
		await readHere(page, "A document another Account read on this device.");
		await page.evaluate(() =>
			localStorage.setItem(
				"speeedy.sync-cursor",
				JSON.stringify({ account: "acct-other", cursor: "gen-other.4" }),
			),
		);
		const { calls } = await fakeSync(page, [
			[200, { sync: true, consent: "on", account: "acct-1" }],
		]);
		await page.goto("/library");
		const question = page.getByRole("dialog", {
			name: "This device has 1 document and reading history that aren't in your account",
		});
		await expect(question).toBeVisible();
		const keep = question.getByRole("button", {
			name: "Keep them on this device only",
		});
		await expect(keep).toBeFocused();
		expect(calls).not.toContain("POST /api/sync/push");

		await keep.click();
		await expect.poll(() => calls).toContain("POST /api/sync/push");
		expect(calls).not.toContain("POST /api/sync/announce");
		expect((await storedDocument(page)).deviceOnly).toBe(true);
	});
});
