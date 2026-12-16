import { expect, type Page, test } from "@playwright/test";
import { openHydrated } from "./hydrated.ts";
import { chooseTheme, saveTheme } from "./theme.ts";

const appRoutes = [
	"/reader",
	"/library",
	"/stats",
	"/training",
	"/s",
	"/account",
];

test.describe("landing /", () => {
	test("is prerendered: the headline is in the HTML without JavaScript", async ({
		request,
	}) => {
		const html = await (await request.get("/")).text();
		expect(html).toMatch(/<h1[^>]*>[^<]*speed reader/i);
		expect(html).toContain('lang="en"');
		expect(html).not.toMatch(/name="robots"[^>]*noindex/);
	});

	test("carries the Swiss Reading Poster tokens in Editorial", async ({
		page,
	}) => {
		await saveTheme(page, "editorial", "light");
		await page.goto("/");
		// Tailwind minifies hex values (#111111 becomes #111), so resolve each token to rgb.
		const tokens = await page.evaluate(() => {
			const resolve = (name: string) => {
				const probe = document.createElement("i");
				probe.style.color = `var(${name})`;
				document.body.append(probe);
				const color = getComputedStyle(probe).color;
				probe.remove();
				return color;
			};
			return {
				paper: resolve("--color-paper"),
				red: resolve("--color-red"),
				ink: resolve("--color-ink"),
				bodyBackground: getComputedStyle(document.body).backgroundColor,
				bodyColor: getComputedStyle(document.body).color,
			};
		});
		expect(tokens.paper).toBe("rgb(239, 241, 241)");
		expect(tokens.red).toBe("rgb(209, 45, 22)");
		expect(tokens.ink).toBe("rgb(17, 17, 17)");
		expect(tokens.bodyBackground).toBe("rgb(239, 241, 241)");
		expect(tokens.bodyColor).toBe("rgb(17, 17, 17)");
	});

	test("has no radii and no shadows on any element in Editorial", async ({
		page,
	}) => {
		await saveTheme(page, "editorial", "light");
		await page.goto("/");
		const offenders = await page.evaluate(() =>
			[...document.querySelectorAll("body *")]
				.filter((el) => {
					const s = getComputedStyle(el);
					return s.borderRadius !== "0px" || s.boxShadow !== "none";
				})
				.map((el) => el.tagName),
		);
		expect(offenders).toEqual([]);
	});

	test("self-hosts Archivo with condensed headlines and wide numerals", async ({
		page,
	}) => {
		const requests: string[] = [];
		page.on("request", (r) => requests.push(r.url()));
		await saveTheme(page, "editorial", "light");
		await page.goto("/");
		await page.evaluate(() => document.fonts.ready);
		expect(await page.evaluate(() => document.fonts.check("1em Archivo"))).toBe(
			true,
		);
		expect(requests.some((u) => u.endsWith("/fonts/archivo-wdth.woff2"))).toBe(
			true,
		);
		expect(requests.filter((u) => !u.startsWith("http://localhost"))).toEqual(
			[],
		);
		const variations = await page.evaluate(() => ({
			headline: getComputedStyle(document.querySelector("h1") as Element)
				.fontVariationSettings,
			numeral: getComputedStyle(document.querySelector(".numeral") as Element)
				.fontVariationSettings,
		}));
		expect(variations.headline).toContain('"wdth" 82');
		expect(variations.numeral).toContain('"wdth" 112');
	});

	test("respects reduced motion", async ({ page }) => {
		await page.emulateMedia({ reducedMotion: "no-preference" });
		await page.goto("/");
		const animated = await page.evaluate(
			() =>
				getComputedStyle(document.querySelector("h1") as Element).animationName,
		);
		expect(animated).not.toBe("none");
		await page.emulateMedia({ reducedMotion: "reduce" });
		const still = await page.evaluate(
			() =>
				getComputedStyle(document.querySelector("h1") as Element).animationName,
		);
		expect(still).toBe("none");
	});

	// Story 6: each Theme follows the system's light or dark until the reader picks one, and
	// the front door wears the reader's Theme like every other page.
	const ground = (page: Page) =>
		page.evaluate(() => ({
			theme: document.documentElement.dataset.theme,
			scheme: document.documentElement.dataset.scheme,
			ground: getComputedStyle(document.documentElement).backgroundColor,
			bar: document
				.querySelector('meta[name="theme-color"]')
				?.getAttribute("content"),
		}));

	test("is Speeedy by default, in the system's light or dark", async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await openHydrated(page, "/");
		await expect(page.locator("main h1")).toBeVisible();
		expect(await ground(page)).toEqual({
			theme: "speeedy",
			scheme: "dark",
			ground: "rgb(26, 32, 39)",
			bar: "#1a2027",
		});
		await page.emulateMedia({ colorScheme: "light" });
		await expect.poll(async () => (await ground(page)).scheme).toBe("light");
		expect((await ground(page)).ground).toBe("rgb(243, 243, 248)");
	});

	test("follows the Theme and appearance the reader saved", async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: "light" });
		await saveTheme(page, "cozy", "dark");
		// The theme-color bar is set once the page hydrates, not by the inline script.
		await openHydrated(page, "/");
		await expect(page.locator("main h1")).toBeVisible();
		expect(await ground(page)).toEqual({
			theme: "cozy",
			scheme: "dark",
			ground: "rgb(28, 23, 20)",
			bar: "#1c1714",
		});
	});

	test("fits at 390px with no horizontal scroll", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto("/");
		const overflow = await page.evaluate(
			() =>
				document.documentElement.scrollWidth -
				document.documentElement.clientWidth,
		);
		expect(overflow).toBeLessThanOrEqual(0);
	});
});

test.describe("app routes", () => {
	for (const route of appRoutes) {
		test(`${route} is a client-only shell with noindex`, async ({
			page,
			request,
		}) => {
			const response = await request.get(route);
			expect(response.status()).toBe(200);
			expect(await response.text()).toMatch(
				/<meta[^>]*name="robots"[^>]*content="noindex"/,
			);
			await page.goto(route);
			await expect(page.locator("main h1")).toBeVisible();
			await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
				"content",
				"noindex",
			);
		});

		test(`${route} fits at 390px`, async ({ page }) => {
			await page.setViewportSize({ width: 390, height: 844 });
			await page.goto(route);
			const overflow = await page.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			);
			expect(overflow).toBeLessThanOrEqual(0);
		});
	}
});

test.describe("themes", () => {
	// The root paints the ground; Speeedy leaves the body clear so its dot grid shows.
	const bg = (page: Page) =>
		page.evaluate(
			() => getComputedStyle(document.documentElement).backgroundColor,
		);

	for (const [colorScheme, ground] of [
		["light", "rgb(243, 243, 248)"],
		["dark", "rgb(26, 32, 39)"],
	] as const) {
		test(`the Theme picker starts on Speeedy in system ${colorScheme}`, async ({
			page,
		}) => {
			await page.emulateMedia({ colorScheme });
			await page.goto("/reader");
			await page.getByRole("button", { name: "Theme", exact: true }).click();
			const families = page.getByRole("group", { name: "Theme" });
			await expect(families.getByRole("radio")).toHaveCount(3);
			for (const [index, name] of [
				"Speeedy",
				"Editorial (experimental)",
				"Cozy",
			].entries()) {
				await expect(
					families.getByRole("radio").nth(index),
				).toHaveAccessibleName(name);
			}
			await expect(
				families.getByRole("radio", { name: "Speeedy" }),
			).toBeChecked();
			await expect(
				page.getByRole("radio", { name: "Match system" }),
			).toBeChecked();
			expect(await bg(page)).toBe(ground);
		});
	}

	test("a theme and light or dark switch and persist on app routes", async ({
		page,
	}) => {
		await page.goto("/reader");
		expect(await bg(page)).toBe("rgb(243, 243, 248)");
		// The menu stays shut until the Theme button opens it, and shuts again after.
		const cozy = page.getByRole("radio", { name: "Cozy", exact: true });
		await expect(cozy).toBeHidden();
		await page.getByRole("button", { name: "Theme", exact: true }).click();
		await expect(cozy).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(cozy).toBeHidden();
		await chooseTheme(page, { appearance: "Dark" });
		expect(await bg(page)).toBe("rgb(26, 32, 39)");
		await chooseTheme(page, { theme: "Cozy" });
		expect(await bg(page)).toBe("rgb(28, 23, 20)");
		await page.reload();
		expect(await bg(page)).toBe("rgb(28, 23, 20)");
		await chooseTheme(page, {
			theme: "Editorial (experimental)",
			appearance: "Light",
		});
		expect(await bg(page)).toBe("rgb(239, 241, 241)");
		await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
			"content",
			"#eff1f1",
		);
	});

	test("with no choice made, the app follows the system light or dark", async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await page.goto("/reader");
		await expect(page.locator("html")).toHaveAttribute("data-scheme", "dark");
		expect(await bg(page)).toBe("rgb(26, 32, 39)");
		// And keeps following it while the page is open.
		await page.emulateMedia({ colorScheme: "light" });
		await expect(page.locator("html")).toHaveAttribute("data-scheme", "light");
		expect(await bg(page)).toBe("rgb(243, 243, 248)");
		// A choice of Light or Dark stops it following.
		await chooseTheme(page, { appearance: "Light" });
		await page.emulateMedia({ colorScheme: "dark" });
		await expect(page.locator("html")).toHaveAttribute("data-scheme", "light");
	});

	test("the old saved Night value opens as Editorial in dark", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem("speeedy.theme", "night"),
		);
		await page.goto("/reader");
		expect(await bg(page)).toBe("rgb(17, 19, 20)");
		await page.getByRole("button", { name: "Theme", exact: true }).click();
		await expect(
			page.getByRole("radio", { name: "Dark", exact: true }),
		).toBeChecked();
		await expect(
			page.getByRole("radio", { name: "Editorial (experimental)" }),
		).toBeChecked();
	});
});
