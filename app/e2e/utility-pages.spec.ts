import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { PLANS } from "@speeedy/contracts";
import { NEWSLETTER_OPEN } from "#lib/newsletter.ts";
import { openHydrated } from "./hydrated.ts";
import { settled } from "./motion.ts";
import { aiFlagsOn } from "./quiz-world.ts";

// Ticket 65: /plus, /support, /share-link and /changelog.
// Titles come from ticket 34's URL map. The changelog quotes past releases, so the
// no-"best" rule for page copy does not apply to it.
const PAGES = [
	{
		path: "/plus",
		h1: "Plus.",
		title: "Speeedy Plus: Sync, Server Voices and Custom Themes",
		copy: true,
	},
	{
		path: "/support",
		h1: "Support Speeedy.",
		title: "Support Speeedy",
		copy: true,
	},
	{
		path: "/share-link",
		h1: "Share Link.",
		title: "Share Text as a Speed Reading Link | Speeedy",
		copy: true,
	},
	{
		path: "/changelog",
		h1: "Changelog.",
		title: "Changelog | Speeedy",
		copy: false,
	},
] as const;

const bodyText = (html: string) =>
	html
		.replace(/<script[\s\S]*?<\/script>/g, "")
		.replace(/<style[\s\S]*?<\/style>/g, "")
		.replace(/<[^>]+>/g, " ")
		.replace(/&#39;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ");

for (const page of PAGES) {
	test.describe(page.path, () => {
		test("prerenders its title, description, canonical and one h1", async ({
			request,
		}) => {
			const response = await request.get(page.path);
			expect(response.status()).toBe(200);
			const html = await response.text();
			expect(html).toContain(`<title>${page.title}</title>`);
			expect(page.title.length).toBeLessThanOrEqual(60);
			const description = /<meta name="description" content="([^"]+)"/.exec(
				html,
			)?.[1];
			expect((description ?? "").length).toBeGreaterThan(40);
			expect((description ?? "").length).toBeLessThanOrEqual(160);
			expect(html).toMatch(
				new RegExp(`<link rel="canonical" href="https?://[^"]+${page.path}"`),
			);
			expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
			expect(bodyText(html)).toContain(page.h1);
		});

		test("never promises a speed multiplier or the best", async ({
			request,
		}) => {
			const body = bodyText(await (await request.get(page.path)).text());
			if (page.copy) expect(body).not.toMatch(/\bbest\b/i);
			expect(body).not.toMatch(/\b\d+(\.\d+)?\s?(x|times)\b/i);
		});

		test("fits at 390px with no sideways scrolling", async ({ page: tab }) => {
			await tab.setViewportSize({ width: 390, height: 844 });
			await tab.goto(page.path);
			await tab.evaluate(() => document.fonts.ready);
			const overflow = await tab.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			);
			expect(overflow).toBeLessThanOrEqual(0);
		});

		for (const viewport of [
			{ name: "390px", width: 390, height: 844 },
			{ name: "desktop", width: 1280, height: 800 },
		]) {
			test(`axe passes at ${viewport.name}`, async ({ page: tab }) => {
				await tab.setViewportSize(viewport);
				await tab.goto(page.path);
				await tab.evaluate(() => document.fonts.ready);
				await settled(tab);
				const results = await new AxeBuilder({ page: tab })
					.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
					.analyze();
				expect(results.violations).toEqual([]);
			});
		}
	});
}

test("the sitemap lists all four pages", async ({ request }) => {
	const xml = await (await request.get("/sitemap.xml")).text();
	for (const page of PAGES) {
		expect(xml).toMatch(new RegExp(`<loc>https?://[^<]+${page.path}</loc>`));
	}
});

const fullNewsletterBlock = async (
	page: import("@playwright/test").Page,
	path: string,
) => {
	await page.goto(path);
	// The block is rendered only while signups can go through (`NEWSLETTER_OPEN`).
	await expect(
		page.locator('main .newsletter[data-variant="full"]'),
	).toHaveCount(NEWSLETTER_OPEN ? 1 : 0);
	await expect(page.locator('.newsletter[data-variant="compact"]')).toHaveCount(
		0,
	);
};

test("the home and Plus pages offer Quiz me Beta only with the flag and AI visible", async ({
	page,
}) => {
	await aiFlagsOn(page);
	for (const path of ["/", "/plus"]) {
		await openHydrated(page, path);
		await expect(page.locator("main")).toContainText("Quiz me Beta");
		await page.evaluate(() =>
			localStorage.setItem("speeedy.ai.hidden", "true"),
		);
		await openHydrated(page, path);
		await expect(page.locator("main")).not.toContainText("Quiz me");
		await page.evaluate(() => localStorage.removeItem("speeedy.ai.hidden"));
	}
});

test.describe("/plus", () => {
	test("leads with Sync, then Server Voices, then what Plus pays for", async ({
		request,
	}) => {
		const html = await (await request.get("/plus")).text();
		const body = bodyText(html.slice(html.indexOf("<main")));
		const sync = body.indexOf(
			"Your Library, Positions and stats on every device",
		);
		const voices = body.indexOf("Server Voices");
		const pays = body.indexOf(
			"Plus pays for sync, Server Voices, Custom Themes and the full Course. What has been free stays free.",
		);
		expect(body).not.toContain("Quiz me");
		expect(sync).toBeGreaterThan(-1);
		expect(voices).toBeGreaterThan(sync);
		expect(pays).toBeGreaterThan(voices);
	});

	test("takes its price and limits from the plan data, and links to checkout", async ({
		page,
	}) => {
		await page.goto("/plus");
		const main = page.locator("main");
		const prices = PLANS.plus.prices.polar;
		const gb = PLANS.plus.limits.syncBytes / 1_000_000_000;
		await expect(main).toContainText(`${gb} GB`);
		await expect(main).toContainText(
			`${PLANS.plus.limits.voiceHoursPerMonth} h`,
		);
		await expect(main).toContainText(`$${prices.annual.usdCents / 100}`);
		await expect(main).toContainText(
			`$${prices.monthly.usdCents / 100} a month`,
		);
		await expect(main.locator('a[href="/account/checkout"]')).toBeVisible();
	});

	test("lists what stays free and names no competitor", async ({ page }) => {
		await page.goto("/plus");
		const main = page.locator("main");
		await expect(main).toContainText("Free core reader, no account needed.");
		await expect(main).not.toContainText(
			/Spreeder|Speechify|Swiftread|Outread|Readwise|Blinkist/i,
		);
	});

	test("carries the full newsletter block, for when checkout opens", async ({
		page,
	}) => {
		await fullNewsletterBlock(page, "/plus");
	});
});

test("the home page and Plus promise no queue or say in the roadmap, and keep every other row", async ({
	page,
}) => {
	for (const path of ["/", "/plus"]) {
		await page.goto(path);
		const main = page.locator("main");
		await expect(main).not.toContainText(
			/priority|roadmap|front of the queue|help choose|what we build next|shape what/i,
		);
		for (const row of [
			"Sync",
			"Server Voices",
			"Custom Themes",
			"The full Course",
		]) {
			await expect(main).toContainText(row);
		}
	}
	await page.goto("/");
	await expect(page.locator("main")).toContainText(
		"Plus pays for servers and new features.",
	);
	await page.goto("/plus");
	await expect(page.locator("#priority")).toHaveCount(0);
	for (const id of ["sync", "voices", "themes", "course", "promotions"]) {
		await expect(page.locator(`#${id}`)).toHaveCount(1);
	}
});

test("the home page and Plus list Custom Themes and the Course, and announce nothing as next", async ({
	page,
}) => {
	for (const path of ["/", "/plus"]) {
		await page.goto(path);
		const main = page.locator("main");
		await expect(main).toContainText("Custom Themes");
		await expect(main).toContainText("The full Course");
		await expect(main).not.toContainText(
			/Next for Plus|AI Recaps|Speed-Reading Course|as they ship/i,
		);
	}
	await page.goto("/plus");
	await expect(page.locator("#course")).toContainText(
		"Lessons 1 and 2 are free",
	);
	await expect(page.locator("#themes")).toContainText("up to 20 themes");
	await expect(page.locator("#themes")).toContainText("keep working");
	await expect(page.locator("#free")).toContainText(
		"The three built-in Themes, and trying the Custom Theme editor",
	);
	await expect(page.locator("#promotions")).toContainText(
		"No promotions, unless you want them",
	);
});

test("Android hides payment links and prices even before hydration", async ({
	page,
}) => {
	// Keep the inline surface marker, but stop the application from hydrating.
	await page.route("**/*.js", (route) => route.abort());
	for (const path of ["/support", "/plus", "/"]) {
		await page.goto(`${path}?ref=twa`);
		await expect(page.locator("html")).toHaveAttribute("data-surface", "twa");
		await expect(page.locator("html[data-hydrated]")).toHaveCount(0);
		await expect(
			page.locator(
				'a[href="/plus"]:visible, a[href="/account/checkout"]:visible, a[href*="ko-fi.com"]:visible, .paid:visible',
			),
		).toHaveCount(0);
	}
});

test.describe("/support", () => {
	test("the Android app keeps the personal note without the funding request", async ({
		page,
	}) => {
		await openHydrated(page, "/support?ref=twa");
		const main = page.locator("main");
		await expect(main).toContainText(
			"I'm Sami, and I build Speeedy on my own.",
		);
		await expect(main).toContainText("Everything that's free now stays free.");
		await expect(main).not.toContainText("Plus and tips pay for the servers");
		await expect(
			main.locator(
				'a[href*="ko-fi.com"], a[href="/plus"], a[href="/account/checkout"]',
			),
		).toHaveCount(0);
	});
	test("has one Ko-fi tip link, the free ways to help and a line to Plus", async ({
		page,
	}) => {
		await page.goto("/support");
		const main = page.locator("main");
		await expect(main).toContainText("Plus and tips pay for the servers");
		await expect(main.locator('a[href*="ko-fi.com"]')).toHaveCount(1);
		await expect(
			main.locator('a[href="https://ko-fi.com/speeedy"]'),
		).toHaveCount(1);
		await expect(
			main.locator('a[href="https://github.com/sami-29/speeedy"]'),
		).toHaveCount(1);
		await expect(main.locator('a[href="/plus"]')).toHaveCount(1);
		await expect(main.locator('a[href="/share-link"]')).toHaveCount(1);
		await expect(main.getByRole("button", { name: /feedback/i })).toHaveCount(
			1,
		);
	});

	test("thanks supporters by name only, with no beta link", async ({
		page,
	}) => {
		await page.goto("/support");
		const thanks = page.locator("main section#thanks");
		await expect(thanks).toContainText("Steven C. Matthews");
		await expect(thanks).not.toContainText(/\$|€|£/);
		await expect(thanks.locator("img")).toHaveCount(0);
		await expect(page.locator("main")).not.toContainText(/\bbeta\b/i);
	});

	test("carries the full newsletter block", async ({ page }) => {
		await fullNewsletterBlock(page, "/support");
	});
});

test.describe("/share-link", () => {
	test("makes a Share Link that opens the text in the reader", async ({
		page,
	}) => {
		await openHydrated(page, "/share-link");
		await page
			.getByRole("textbox", { name: "Text to share" })
			.fill("A short note for my readers.");
		await page.getByRole("button", { name: "Create Share Link" }).click();
		const link = page.getByRole("textbox", { name: "Share Link", exact: true });
		await expect(link).toHaveValue(/\/s#1\./);
		await page.goto(await link.inputValue());
		await expect(page).toHaveURL(/\/reader/);
	});

	test("answers what a writer asks before sharing", async ({ page }) => {
		await page.goto("/share-link");
		const questions = page.locator("main h2");
		await expect(questions).toContainText([
			/see my text/i,
			/how long/i,
			/expire/i,
			/reader see/i,
		]);
	});
});

test.describe("/changelog", () => {
	test("shows 2.0.0 first, then every 1.x release", async ({ page }) => {
		await page.goto("/changelog");
		const versions = await page
			.locator("main section[data-version]")
			.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-version")));
		expect(versions).toEqual(["2.0.0", "1.3.0", "1.2.0", "1.1.0", "1.0.0"]);
		const next = page.locator('section[data-version="2.0.0"]');
		await expect(next).toContainText("Ticker mode");
		await expect(next).not.toContainText("](");
		await expect(
			next.locator('a[href^="https://github.com/sami-29/speeedy/"]').first(),
		).toBeVisible();
	});

	test("carries the full newsletter block", async ({ page }) => {
		await fullNewsletterBlock(page, "/changelog");
	});
});
