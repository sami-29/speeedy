import { expect, type Page, test } from "@playwright/test";

// Speeedy Classic: the frozen 1.x app, served at /classic/ on the same origin as 2.0. These
// run against the built site, which carries the copy of the `classic` package in static/classic.

type Posted = {
	events: { event: string; properties: Record<string, unknown> }[];
};

/** Answers /api/e as the Worker does and keeps what the page sent. */
async function captureEvents(page: Page) {
	const posts: Posted[] = [];
	await page.route("**/api/e", async (route) => {
		posts.push(route.request().postDataJSON() as Posted);
		await route.fulfill({
			status: 202,
			contentType: "application/json",
			body: "{}",
		});
	});
	return {
		posts,
		events: (name: string) =>
			posts.flatMap((post) => post.events).filter((e) => e.event === name),
	};
}

const banner = (page: Page) =>
	page.getByRole("region", { name: "Speeedy Classic" });
// The survey's form is the banner's own light DOM, slotted into the modal dialog (which draws
// the dialog role in its shadow root), so it is found through the banner, not through the role.
const survey = (page: Page) => page.locator("classic-banner");

test.describe("Speeedy Classic at /classic/", () => {
	test("serves the 1.x app, and says noindex in the header and in the page", async ({
		page,
	}) => {
		const response = await page.goto("/classic/");
		expect(response?.status()).toBe(200);
		expect(response?.headers()["x-robots-tag"]).toBe("noindex");
		await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
			"content",
			"noindex",
		);
		await expect(page).toHaveTitle(/Speeedy — Free Open-Source Speed Reader/);
		// 1.x's own page, not 2.0's: its hash routes work under the base path.
		await page.goto("/classic/#/benchmark");
		await expect(page.getByText("Reading Baseline Test").first()).toBeVisible();
	});

	test("registers its own service worker under /classic/, and leaves / to 2.0's", async ({
		page,
	}) => {
		await page.goto("/classic/");
		await expect
			.poll(() =>
				page.evaluate(async () =>
					(await navigator.serviceWorker.getRegistrations()).map((r) => ({
						scope: new URL(r.scope).pathname,
						script: new URL(
							(r.active ?? r.waiting ?? r.installing)?.scriptURL ?? "http://x/",
						).pathname,
					})),
				),
			)
			.toContainEqual({ scope: "/classic/", script: "/classic/sw.js" });
		const all = await page.evaluate(async () =>
			(await navigator.serviceWorker.getRegistrations()).map(
				(r) => new URL(r.scope).pathname,
			),
		);
		// Nothing of Classic's sits at the root, where it would take over 2.0's pages.
		const root = await page.evaluate(async () => {
			const registration = await navigator.serviceWorker.getRegistration("/");
			return (
				registration &&
				new URL(
					(
						registration.active ??
						registration.waiting ??
						registration.installing
					)?.scriptURL ?? "http://x/",
				).pathname
			);
		});
		expect(root ?? "").not.toBe("/classic/sw.js");
		expect(all).toContain("/classic/");
	});

	test("offers 2.0 in a banner, as a full page load to its front door", async ({
		page,
	}) => {
		await captureEvents(page);
		await page.goto("/classic/");
		const link = banner(page).getByRole("link", {
			name: "Back to Speeedy 2.0",
		});
		await expect(link).toBeVisible();
		await expect(link).toHaveAttribute("href", "/");
		await link.click();
		await expect(page).toHaveURL(/\/$/);
		await expect(page).not.toHaveURL(/classic/);
	});

	test("shows two plain text links in the strip", async ({ page }) => {
		await page.goto("/classic/");
		const strip = banner(page);
		// The whole strip: with no retirement flag set, nothing else shows in it.
		await expect(strip).toHaveText(
			"Back to Speeedy 2.0 · Tell us what's missing",
		);
		await expect(strip.getByRole("link")).toHaveText([
			"Back to Speeedy 2.0",
			"Tell us what's missing",
		]);
		await expect(strip.locator(".btn")).toHaveCount(0);
	});

	test("keeps the strip and feedback out of the 1.x reader", async ({
		page,
	}) => {
		await captureEvents(page);
		await page.goto("/classic/");
		await expect(banner(page)).toBeVisible();
		const text = Buffer.from("These are the words in a shared reading text.");
		const readerHash = `/read/${text.toString("base64url")}`;
		await page.evaluate((hash) => {
			location.hash = hash;
		}, readerHash);
		await expect(page.locator("rsvp-reader")).toBeVisible();
		await expect(banner(page)).toHaveCount(0);
		await expect(
			page.getByRole("link", { name: "Back to Speeedy 2.0" }),
		).toHaveCount(0);
		await expect(
			page.getByRole("heading", { name: "What is missing from 2.0?" }),
		).toHaveCount(0);
		await page.evaluate(() => {
			location.hash = "";
		});
		await expect(banner(page)).toBeVisible();
	});

	test("opens a survey from 'Tell us what's missing' and sends it through /api/e", async ({
		page,
	}) => {
		const sent = await captureEvents(page);
		await page.goto("/classic/");
		const feedbackLink = banner(page).getByRole("link", {
			name: "Tell us what's missing",
		});
		await feedbackLink.press("Enter");

		await expect(page.getByRole("dialog")).toBeVisible();
		const dialog = survey(page);
		const send = dialog.getByRole("button", { name: "Send", exact: true });
		await expect(send).toBeDisabled();
		await dialog
			.getByRole("textbox", { name: /What did you use in Classic/ })
			.fill("The pomodoro timer and a quieter theme.");
		await send.click();
		await expect(dialog.getByText("Thank you.")).toBeVisible();

		const [feedback] = sent.events("feedback_sent");
		expect(feedback.properties).toEqual({
			topic: "idea",
			area: "other",
			message: "The pomodoro timer and a quieter theme.",
			app_version: "classic",
			route: "/classic",
			surface: "web",
		});
		// The honeypot travels with it, empty, as the Worker requires of feedback.
		const post = sent.posts.find((p) =>
			p.events.some((e) => e.event === "feedback_sent"),
		);
		expect(post).toMatchObject({ website: "" });
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(feedbackLink).toBeFocused();
		await expect(page).toHaveURL(/\/classic\/$/);
	});

	test("keeps the message and says so when the Worker is not there", async ({
		page,
	}) => {
		await page.route("**/api/e", (route) => route.abort());
		await page.goto("/classic/");
		await banner(page)
			.getByRole("link", { name: "Tell us what's missing" })
			.click();
		const dialog = survey(page);
		const box = dialog.getByRole("textbox", {
			name: /What did you use in Classic/,
		});
		await box.fill("More voices");
		await dialog.getByRole("button", { name: "Send", exact: true }).click();
		await expect(dialog.getByRole("alert")).toHaveText(/Could not send/);
		await expect(box).toHaveValue("More voices");
	});

	test("counts a view of /classic by its route only, once, whatever the hash does", async ({
		page,
	}) => {
		const sent = await captureEvents(page);
		await page.goto("/classic/#/learn?secret=abc");
		await page.evaluate(() => {
			location.hash = "/benchmark";
		});
		await expect.poll(() => sent.events("$pageview")).toHaveLength(1);
		expect(sent.events("$pageview")[0].properties).toEqual({
			route: "/classic",
		});
		expect(JSON.stringify(sent.posts)).not.toContain("secret");
		expect(JSON.stringify(sent.posts)).not.toContain("benchmark");
	});

	test("still has the Library of a returning 1.x reader", async ({ page }) => {
		await captureEvents(page);
		// A first visit makes 1.x create its database, as it did for this reader before 2.0.
		await page.goto("/classic/#/app");
		await expect(page.locator("app-page")).toBeAttached();
		await page.evaluate(async () => {
			await new Promise<void>((done, fail) => {
				const open = indexedDB.open("speeedy-db", 2);
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction(["profile", "documents"], "readwrite");
					const profiles = tx.objectStore("profile");
					const get = profiles.get("user-profile");
					get.onsuccess = () => {
						profiles.put(
							{ ...get.result, onboardingSeen: true },
							"user-profile",
						);
					};
					tx.objectStore("documents").put({
						id: "doc-essay",
						title: "The Old Essay",
						text: "A long essay the reader had saved in 1.x.",
						wordCount: 9,
						savedAt: "2026-03-01T10:00:00.000Z",
						resumeWordIndex: 3,
						completionPercent: 33,
					});
					tx.oncomplete = () => {
						db.close();
						done();
					};
					tx.onerror = () => fail(tx.error);
				};
			});
		});

		await page.goto("/classic/#/app");
		await page.reload();
		await expect(page.getByText("The Old Essay").first()).toBeVisible();
		await expect(banner(page)).toBeVisible();
	});
});

test.describe("2.0 links to Classic", () => {
	test("from the reader's settings, as a full page load to /classic/", async ({
		page,
	}) => {
		await page.goto("/reader");
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill("One short text to open the reader with.");
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page.getByTestId("word")).toHaveText(/\S/);
		await page.getByRole("button", { name: "Pause", exact: true }).click();
		await page.getByRole("button", { name: "Settings", exact: true }).click();

		const panel = page.getByTestId("settings-panel");
		await expect(panel).toBeVisible();
		const link = panel.getByRole("link", { name: "Open Speeedy Classic" });
		await link.scrollIntoViewIfNeeded();
		await expect(link).toHaveAttribute("href", "/classic/");
		await expect(link).toHaveAttribute("data-sveltekit-reload", /.*/);

		await link.click();
		await expect(page).toHaveURL(/\/classic\/$/);
		await expect(banner(page)).toBeVisible();
	});
});
