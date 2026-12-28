import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { seedSessions } from "./sessions.ts";
import { chooseTheme } from "./theme.ts";

// A 2 by 2 PNG, enough for the photo picker to take.
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
	"base64",
);

/** Anything drawn as an emoji. The avatar and the profile never show one. */
const EMOJI = /\p{Extended_Pictographic}/u;

const avatar = (page: Page) =>
	page.getByRole("link", { name: /^Your profile/ });

/** 1,500 words at 320 wpm in one Session: First thousand and 300 wpm are earned. */
const EARNS_TWO = [{ wordsRead: 1_500, wpm: 320, activeMs: 281_250 }];

test.describe("the avatar", () => {
	test("sits at the right of the app header and opens the profile", async ({
		page,
	}) => {
		await page.goto("/library");
		const link = avatar(page);
		await expect(link).toBeVisible();
		const header = await page.locator("header").boundingBox();
		const box = await link.boundingBox();
		if (!header || !box) throw new Error("no header");
		expect(header.x + header.width - (box.x + box.width)).toBeLessThan(64);
		await link.click();
		await expect(page).toHaveURL(/\/account$/);
		await expect(page.locator("main h1")).toBeVisible();
	});

	test("keeps the header on one line at 320px, so the theme picker drops below the Theme button", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 320, height: 640 });
		await page.goto("/reader");
		const wordmark = await page
			.getByRole("link", { name: "Speeedy", exact: true })
			.boundingBox();
		const box = await avatar(page).boundingBox();
		const theme = await page
			.getByRole("button", { name: "Theme", exact: true })
			.boundingBox();
		if (!wordmark || !box || !theme) throw new Error("no header");
		expect(
			Math.abs(box.y + box.height / 2 - (wordmark.y + wordmark.height / 2)),
		).toBeLessThan(4);
		expect(Math.abs(theme.y - wordmark.y)).toBeLessThan(12);
		await chooseTheme(page, { appearance: "Dark" });
		await expect(page.locator("#theme-picker")).toBeHidden();
	});

	test("without a name or photo shows the focus mark, never an emoji or an empty circle", async ({
		page,
	}) => {
		await page.goto("/library");
		const link = avatar(page);
		await expect(link.getByTestId("focus-mark")).toBeVisible();
		await expect(link.locator("img")).toHaveCount(0);
		expect((await link.textContent()) ?? "").not.toMatch(EMOJI);
	});

	test("shows initials on the accent disc once there is a name, and the photo once there is one", async ({
		page,
	}) => {
		await page.goto("/account");
		await expect(page.getByRole("heading", { level: 1 })).toHaveText("Profile");
		await page.getByRole("button", { name: "Add your name" }).click();
		await page.getByRole("textbox", { name: "Your name" }).fill("Rowan Hale");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.locator("main h1")).toHaveText("Rowan Hale");

		const link = avatar(page);
		await expect(link).toHaveText("RH");
		const colours = await link.evaluate((element) => {
			const probe = document.createElement("i");
			probe.style.color = "var(--color-accent)";
			document.body.append(probe);
			const accent = getComputedStyle(probe).color;
			probe.remove();
			return { accent, disc: getComputedStyle(element).backgroundColor };
		});
		expect(colours.disc).toBe(colours.accent);

		await page.getByLabel("Add a photo").setInputFiles({
			name: "me.png",
			mimeType: "image/png",
			buffer: PNG,
		});
		await expect(link.locator("img")).toHaveCount(1);
		await expect(
			page.getByRole("button", { name: "Use initials" }),
		).toBeVisible();

		// Both are kept on this device.
		await page.reload();
		await expect(page.locator("main h1")).toHaveText("Rowan Hale");
		await expect(avatar(page).locator("img")).toHaveCount(1);

		await page.getByRole("button", { name: "Use initials" }).click();
		await expect(avatar(page)).toHaveText("RH");
	});

	test("carries the 1.x name and photo over, and never the emoji", async ({
		page,
	}) => {
		const photo = `data:image/png;base64,${PNG.toString("base64")}`;
		// A 1.x reader's browser: `speeedy-db` as 1.x built it, on the same origin.
		await page.goto("/robots.txt");
		await page.evaluate(async (image) => {
			await new Promise<void>((done, fail) => {
				const open = indexedDB.open("speeedy-db", 2);
				open.onupgradeneeded = () => {
					open.result.createObjectStore("profile");
					open.result.createObjectStore("documents", { keyPath: "id" });
				};
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const tx = open.result.transaction("profile", "readwrite");
					tx.objectStore("profile").put(
						{
							id: "p1",
							displayName: "Rowan Hale",
							avatarEmoji: "\u{1F98A}",
							avatarImage: image,
							settings: {},
							sessions: [],
						},
						"user-profile",
					);
					tx.oncomplete = () => {
						open.result.close();
						done();
					};
					tx.onerror = () => fail(tx.error);
				};
			});
		}, photo);
		await page.goto("/library");
		await expect(avatar(page).locator("img")).toHaveCount(1, {
			timeout: 10_000,
		});
		await page.goto("/account");
		await expect(page.locator("main h1")).toHaveText("Rowan Hale");
		expect((await page.locator("main").textContent()) ?? "").not.toMatch(EMOJI);
	});
});

test.describe("the profile", () => {
	test("has Reading since as the only line under the name, and links to Stats", async ({
		page,
	}) => {
		await seedSessions(page, EARNS_TWO);
		await page.goto("/account");
		await expect(page.getByTestId("profile-since")).toHaveText(
			/^Reading since \S.*\d{4}$/,
		);
		await expect(
			page.getByRole("link", { name: "Your Stats" }),
		).toHaveAttribute("href", "/stats");
	});

	test("gives a new reader three Next up, an empty shelf and Still ahead folded away", async ({
		page,
	}) => {
		await page.goto("/account");
		const next = page.getByRole("region", { name: "Next up" });
		await expect(next.getByRole("listitem")).toHaveCount(3);
		await expect(next.getByRole("img", { name: /, locked$/ })).toHaveCount(3);
		await expect(page.getByTestId("earned-count")).toHaveText("0 of 20");
		await expect(page.getByRole("img", { name: /, earned$/ })).toHaveCount(0);
		const ahead = page.getByRole("group").filter({ hasText: "Still ahead" });
		await expect(ahead).not.toHaveAttribute("open");
		await ahead.getByText("Still ahead").click();
		await expect(ahead.getByRole("img", { name: /, locked$/ })).toHaveCount(17);
		expect((await page.locator("main").textContent()) ?? "").not.toMatch(EMOJI);
	});

	test("shows only what is earned, n of 20 with each date, and the rule on a tap", async ({
		page,
	}) => {
		await seedSessions(page, EARNS_TWO);
		await page.goto("/account");
		const shelf = page.getByRole("region", { name: "Earned" });
		await expect(page.getByTestId("earned-count")).toHaveText("2 of 20");
		await expect(shelf.getByRole("img", { name: /, earned$/ })).toHaveCount(2);
		await expect(
			shelf.getByRole("img", { name: "First thousand, earned" }),
		).toBeVisible();
		await expect(
			shelf.getByRole("img", { name: "300 wpm, earned" }),
		).toBeVisible();
		await expect(shelf.getByTestId("earned-date")).toHaveCount(2);

		const badge = shelf.getByRole("button", { name: "First thousand" });
		await badge.click();
		await expect(badge).toHaveAttribute("aria-expanded", "true");
		await expect(shelf.getByText("Read 1,000 words in all.")).toBeVisible();

		// Something is earned, so Next up shows two.
		const next = page.getByRole("region", { name: "Next up" });
		await expect(next.getByRole("listitem")).toHaveCount(2);
	});

	test("marks what was earned since the last visit New, with a red dot on the avatar until then", async ({
		page,
	}) => {
		await seedSessions(page, EARNS_TWO);
		await page.goto("/library");
		await expect(avatar(page)).toHaveAccessibleName(
			"Your profile, new achievements",
		);
		await expect(avatar(page).getByTestId("avatar-dot")).toBeVisible();

		await avatar(page).click();
		const shelf = page.getByRole("region", { name: "Earned" });
		await expect(shelf.getByText("New", { exact: true })).toHaveCount(2);
		await expect(avatar(page).getByTestId("avatar-dot")).toHaveCount(0);

		await page.goto("/library");
		await expect(avatar(page)).toHaveAccessibleName("Your profile");
		await page.goto("/account");
		await expect(page.getByTestId("earned-count")).toHaveText("2 of 20");
		await expect(shelf.getByText("New", { exact: true })).toHaveCount(0);
	});

	test("Show achievements off hides the sections and the avatar dot", async ({
		page,
	}) => {
		await seedSessions(page, EARNS_TWO);
		await page.addInitScript(() => {
			if (localStorage.getItem("seeded-profile")) return;
			localStorage.setItem("seeded-profile", "1");
			localStorage.setItem(
				"speeedy.profile",
				JSON.stringify({ showAchievements: false }),
			);
		});
		await page.goto("/library");
		await expect(avatar(page)).toBeVisible();
		await expect(avatar(page).getByTestId("avatar-dot")).toHaveCount(0);

		await page.goto("/account");
		const show = page.getByRole("switch", { name: /Show achievements/ });
		await expect(show).not.toBeChecked();
		await expect(page.getByRole("region", { name: "Next up" })).toHaveCount(0);
		await expect(page.getByRole("region", { name: "Earned" })).toHaveCount(0);
		await expect(page.getByText("Still ahead")).toHaveCount(0);

		await show.check();
		await expect(page.getByRole("region", { name: "Earned" })).toBeVisible();
	});

	for (const viewport of [
		{ name: "390px", width: 390, height: 844 },
		{ name: "1440px", width: 1440, height: 900 },
	]) {
		for (const appearance of ["Light", "Dark"] as const) {
			test(`passes axe at ${viewport.name} in ${appearance.toLowerCase()}`, async ({
				page,
			}) => {
				await page.setViewportSize(viewport);
				await seedSessions(page, EARNS_TWO);
				await page.goto("/account");
				await chooseTheme(page, { appearance });
				await page.getByText("Still ahead").click();
				await page
					.getByRole("region", { name: "Earned" })
					.getByRole("button", { name: "First thousand" })
					.click();
				await page.evaluate(() => document.fonts.ready);
				await settled(page);
				const results = await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
					.analyze();
				expect(results.violations).toEqual([]);
				const overflow = await page.evaluate(
					() => document.documentElement.scrollWidth - window.innerWidth,
				);
				expect(overflow).toBeLessThanOrEqual(0);
			});
		}
	}
});
