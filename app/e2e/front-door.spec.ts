import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openHydrated } from "./hydrated.ts";
import { asTable } from "./library-view.ts";

const TITLE = "Speeedy: Free Online Speed Reader, No Account";
const DESCRIPTION =
	"Paste text or open a PDF, EPUB or DOCX and read it word by word at a pace you choose. Free, open source, no account, nothing uploaded.";
const LINK = "https://example.com/some-article";
const LINK_MESSAGE =
	"Speeedy can't open links. Open the page, copy its text and paste it here.";
const TEXT =
	`one two three four five six seven eight nine ten eleven twelve ${"more ".repeat(60)}`.trim();

// Everything the build wrote that a crawler can fetch as a page: `index.html` is `/`,
// `foo.html` is `/foo`. The fallback page and the app routes are not public pages.
function prerenderedPublicPaths(): string[] {
	const root = join(process.cwd(), "build");
	const paths: string[] = [];
	const walk = (dir: string, prefix: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (entry.name === "_app") continue;
				walk(join(dir, entry.name), `${prefix}/${entry.name}`);
			} else if (entry.name.endsWith(".html")) {
				const name = entry.name.slice(0, -".html".length);
				// The SPA fallback (shell.html) and the 404 page are not public routes.
				if (name === "shell" || name === "404") continue;
				paths.push(name === "index" ? prefix || "/" : `${prefix}/${name}`);
			}
		}
	};
	walk(root, "");
	// /classic is 1.x copied into the build after SvelteKit: noindexed, never in the sitemap.
	const app = [
		"/reader",
		"/library",
		"/stats",
		"/training",
		"/s",
		"/account",
		"/classic",
		"/move",
	];
	return paths
		.filter((p) => !app.some((a) => p === a || p.startsWith(`${a}/`)))
		.sort();
}

test.describe("front door: prerendered HTML", () => {
	test("carries the title, description, canonical and share tags without JavaScript", async ({
		request,
	}) => {
		const html = await (await request.get("/")).text();
		expect(html).toContain(`<title>${TITLE}</title>`);
		expect(html).toContain(`<meta name="description" content="${DESCRIPTION}"`);
		expect(html).toMatch(/<link rel="canonical" href="https?:\/\/[^"]+\/"/);
		expect(html).toContain(`<meta property="og:title" content="${TITLE}"`);
		expect(html).toContain(
			`<meta property="og:description" content="${DESCRIPTION}"`,
		);
		expect(html).toMatch(
			/<meta property="og:image" content="https?:\/\/[^"]+\/og-image\.png"/,
		);
		expect(html).toContain('<meta property="og:image:width" content="1200"');
		expect(html).toContain('<meta property="og:image:height" content="630"');
		expect(html).toMatch(/<meta property="og:image:alt" content="[^"]+"/);
		expect(html).toContain(
			'<meta name="twitter:card" content="summary_large_image"',
		);
	});

	test("has the paste box and the Spreeder line in the HTML", async ({
		request,
	}) => {
		const html = await (await request.get("/")).text();
		expect(html).toContain("Text to read");
		expect(html).toMatch(
			/<a[^>]*href="\/spreeder-alternative"[^>]*>\s*A free, open-source alternative to Spreeder\s*<\/a>/,
		);
		expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
	});

	test("never promises a speed multiplier or the best", async ({ request }) => {
		const html = await (await request.get("/")).text();
		const body = html
			.replace(/<script[\s\S]*?<\/script>/g, "")
			.replace(/<style[\s\S]*?<\/style>/g, "")
			.replace(/<[^>]+>/g, " ");
		expect(body).not.toMatch(/\bbest\b/i);
		expect(body).not.toMatch(/\b\d+(\.\d+)?\s?(x|times)\b/i);
	});

	test("links the comparison page under its route (the page itself is ticket 63)", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		await expect(
			page.getByRole("link", {
				name: "A free, open-source alternative to Spreeder",
			}),
		).toHaveAttribute("href", "/spreeder-alternative");
	});

	test("the og image is served at 1200 by 630", async ({ request }) => {
		const response = await request.get("/og-image.png");
		expect(response.status()).toBe(200);
		expect(response.headers()["content-type"]).toContain("image/png");
		const bytes = await response.body();
		expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([
			1200, 630,
		]);
	});
});

test.describe("Free and Plus", () => {
	test("Start reading free takes the keyboard to the paste box", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		const link = page.getByRole("link", { name: "Start reading free" });
		await link.focus();
		await page.keyboard.press("Enter");
		await expect(
			page.getByRole("textbox", { name: "Text to read" }),
		).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(
			page.getByRole("button", { name: "Start", exact: true }),
		).toBeFocused();
	});

	test("the Android app offers Free without any payment copy", async ({
		page,
	}) => {
		await openHydrated(page, "/?ref=twa");
		const plans = page.locator("#plus");
		await expect(plans).toContainText("on-device Kokoro voice");
		await expect(
			plans.getByRole("link", { name: "Start reading free" }),
		).toBeVisible();
		await expect(plans).not.toContainText(/\$|Plus|checkout|launch offer/i, {
			useInnerText: true,
		});
	});
});

test.describe("paste or drop box", () => {
	test("paste, Start opens the reader and reads the text", async ({ page }) => {
		await openHydrated(page, "/");
		await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page).toHaveURL(/\/reader$/);
		await expect(page.getByTestId("word")).toHaveText(/\S/);
		await expect(page.getByTestId("wpm")).toHaveText("250 WPM");
		await page.getByRole("button", { name: "Play", exact: true }).click();
		await expect(page.getByTestId("word")).toHaveText(/^(two|three|four)$/, {
			timeout: 4000,
		});
	});

	test("Start with nothing pasted says so and stays on the page", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page.getByRole("alert")).toHaveText("Paste some text first.");
		await expect(page).toHaveURL(/\/$/);
	});

	test("a pasted link alone says Speeedy can't open links, keeps the text and stays", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		const box = page.getByRole("textbox", { name: "Text to read" });
		await box.fill(`${LINK}\n`);
		const start = page.getByRole("button", { name: "Start" });
		await start.click();
		await expect(page.getByRole("alert")).toHaveText(LINK_MESSAGE);
		await expect(box).toHaveValue(`${LINK}\n`);
		await expect(page).toHaveURL(/\/$/);
		// Editing the text takes the message away, and text with links still opens.
		await box.fill(`Read ${LINK} and then ${TEXT}`);
		await expect(page.getByRole("alert")).toHaveCount(0);
		await start.click();
		await expect(page).toHaveURL(/\/reader$/);
	});

	test("an address without a scheme opens as text", async ({ page }) => {
		await openHydrated(page, "/");
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill("example.com/article");
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page).toHaveURL(/\/reader$/);
	});

	test("a link dropped alone lands in the box with the same message", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		const box = page.getByTestId("paste-box");
		const data = await page.evaluateHandle((link) => {
			const transfer = new DataTransfer();
			transfer.setData("text/plain", link);
			return transfer;
		}, LINK);
		await box.dispatchEvent("dragover", { dataTransfer: data });
		await box.dispatchEvent("drop", { dataTransfer: data });
		await expect(page.getByRole("alert")).toHaveText(LINK_MESSAGE);
		await expect(
			page.getByRole("textbox", { name: "Text to read" }),
		).toHaveValue(LINK);
		await expect(page).toHaveURL(/\/$/);
	});

	test("choosing a file opens the reader with it", async ({ page }) => {
		await openHydrated(page, "/");
		await page.locator('input[type="file"]').setInputFiles({
			name: "note.txt",
			mimeType: "text/plain",
			buffer: Buffer.from(TEXT),
		});
		await expect(page).toHaveURL(/\/reader$/);
		// It opens paused on the first word.
		await expect(page.getByTestId("word")).toHaveText("one");
	});

	test("dropping a file on the box opens the reader with it", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		const box = page.getByTestId("paste-box");
		const data = await page.evaluateHandle((text) => {
			const transfer = new DataTransfer();
			transfer.items.add(
				new File([text], "dropped.txt", { type: "text/plain" }),
			);
			return transfer;
		}, TEXT);
		await box.dispatchEvent("dragover", { dataTransfer: data });
		await box.dispatchEvent("drop", { dataTransfer: data });
		await expect(page).toHaveURL(/\/reader$/);
		// It opens paused on the first word.
		await expect(page.getByTestId("word")).toHaveText("one");
	});

	test("a file the reader cannot open ends in the Library with a message, not a crash", async ({
		page,
	}) => {
		await openHydrated(page, "/");
		await page.locator('input[type="file"]').setInputFiles({
			name: "picture.png",
			mimeType: "image/png",
			buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		});
		await expect(page).toHaveURL(/\/library$/);
		await expect(page.getByRole("alert")).toContainText("not text");
	});

	test("pasted text wins over the Library's current document, and is kept in the Library", async ({
		page,
	}) => {
		await asTable(page);
		const earlier = `Earlier note\n\n${"before ".repeat(80)}`.trim();
		const fresh = `Fresh paste\n\n${"after ".repeat(80)}`.trim();
		// The Library already holds a current document.
		await openHydrated(page, "/reader");
		await page.getByRole("textbox", { name: "Text to read" }).fill(earlier);
		await page.getByRole("button", { name: "Start" }).click();
		// It opens paused on its first word, the title's.
		await expect(page.getByTestId("word")).toHaveText("Earlier");

		await openHydrated(page, "/");
		await page.getByRole("textbox", { name: "Text to read" }).fill(fresh);
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page).toHaveURL(/\/reader$/);
		await expect(page.getByTestId("word")).toHaveText("Fresh");
		await page.waitForTimeout(500);
		await expect(page.getByTestId("word")).toHaveText("Fresh");

		await openHydrated(page, "/library");
		await expect(
			page.getByRole("row").filter({ hasText: "Fresh paste" }),
		).toHaveCount(1);
		await expect(
			page.getByRole("row").filter({ hasText: "Earlier note" }),
		).toHaveCount(1);
	});

	test("the text never goes into the URL or a request", async ({ page }) => {
		const secret = "kumquat-marmalade-zebra";
		const urls: string[] = [];
		page.on("request", (r) => urls.push(`${r.url()} ${r.postData() ?? ""}`));
		await openHydrated(page, "/");
		await page.getByRole("textbox", { name: "Text to read" }).fill(secret);
		await page.getByRole("button", { name: "Start" }).click();
		await expect(page).toHaveURL(/\/reader$/);
		expect(urls.filter((u) => u.includes(secret))).toEqual([]);
	});
});

test("the home page line says what Speeedy helps with, with no speed claim", async ({
	page,
}) => {
	await openHydrated(page, "/");
	await expect(
		page.getByRole("heading", { level: 1, name: "Read anything faster." }),
	).toBeVisible();
	const lead = page.locator("p.lead").first();
	await expect(lead).toContainText("listen along");
	await expect(lead).toContainText("keeps your place");
	await expect(lead).not.toContainText(/\d|study|studies|times faster/i);
});

for (const width of [320, 390]) {
	test(`home fits at 200% text on a ${width}px phone`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await openHydrated(page, "/");
		await page.evaluate(async () => {
			document.documentElement.style.fontSize = "200%";
			await document.fonts.ready;
		});
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});
}

test.describe("robots.txt", () => {
	test("allows every crawler and points to the sitemap", async ({
		request,
	}) => {
		const response = await request.get("/robots.txt");
		expect(response.status()).toBe(200);
		expect(response.headers()["content-type"]).toContain("text/plain");
		const text = await response.text();
		expect(text).toMatch(/^User-agent: \*$/m);
		expect(text).toMatch(/^Allow: \/$/m);
		expect(text).not.toMatch(/^Disallow:\s*\S/m);
		expect(text).toMatch(/^Sitemap: https?:\/\/[^\s]+\/sitemap\.xml$/m);
		expect(response.headers()["x-robots-tag"]).toBeUndefined();
	});
});

test.describe("sitemap.xml", () => {
	test("lists absolute URLs on the configured origin, with real lastmod dates", async ({
		request,
	}) => {
		const robots = await (await request.get("/robots.txt")).text();
		const origin = new URL(
			(/^Sitemap: (\S+)$/m.exec(robots) as RegExpExecArray)[1] as string,
		).origin;

		const response = await request.get("/sitemap.xml");
		expect(response.status()).toBe(200);
		expect(response.headers()["content-type"]).toContain("xml");
		const xml = await response.text();
		const entries = [
			...xml.matchAll(
				/<url><loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod><\/url>/g,
			),
		];
		expect(entries.length).toBeGreaterThan(0);
		const today = new Date().toISOString().slice(0, 10);
		for (const [, loc, lastmod] of entries) {
			expect(new URL(loc as string).origin).toBe(origin);
			expect(lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(Number.isNaN(Date.parse(lastmod as string))).toBe(false);
			expect((lastmod as string) <= today).toBe(true);
		}
	});

	test("lists exactly the prerendered public routes, each of which loads", async ({
		request,
	}) => {
		const xml = await (await request.get("/sitemap.xml")).text();
		const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
			.map((m) => new URL(m[1] as string).pathname)
			.sort();
		expect(paths).toEqual(prerenderedPublicPaths());
		for (const path of paths) {
			expect((await request.get(path)).status(), path).toBe(200);
		}
	});

	test("leaves out the app routes", async ({ request }) => {
		const xml = await (await request.get("/sitemap.xml")).text();
		for (const route of ["/reader", "/library", "/stats", "/training", "/s"]) {
			expect(xml).not.toContain(`${route}</loc>`);
		}
		expect((await request.get("/sitemap.xml")).headers()["x-robots-tag"]).toBe(
			undefined,
		);
	});
});

test.describe("indexing", () => {
	test("public routes carry no noindex, in the HTML or a header", async ({
		request,
	}) => {
		for (const path of ["/", "/robots.txt", "/sitemap.xml", "/og-image.png"]) {
			const response = await request.get(path);
			expect(response.headers()["x-robots-tag"], path).toBeUndefined();
			if (path === "/") {
				expect(await response.text()).not.toMatch(
					/<meta[^>]*name="robots"[^>]*>/,
				);
			}
		}
	});

	test("the app routes still say noindex", async ({ request }) => {
		for (const path of ["/reader", "/library", "/stats", "/training", "/s"]) {
			expect(await (await request.get(path)).text(), path).toMatch(
				/<meta[^>]*name="robots"[^>]*content="noindex"/,
			);
		}
	});
});
