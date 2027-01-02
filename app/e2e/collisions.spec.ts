import { expect, type Page, test } from "@playwright/test";
import { layoutFaults } from "./collisions.ts";
import { openHydrated } from "./hydrated.ts";
import { settled } from "./motion.ts";
import {
	answerAll,
	button,
	check,
	choice,
	inPanel,
	open,
	readFor,
	standIn,
} from "./quiz-world.ts";
import { stubSpeech } from "./speech-stub.ts";

// No page lays one control over another, runs a control off the screen or scrolls sideways,
// from the smallest phone to a wide desktop.

const SIZES = [
	[320, 640],
	[360, 740],
	[390, 844],
	[667, 375],
	[768, 1024],
	[844, 390],
	[861, 800],
	[1000, 800],
	[1199, 800],
	[1200, 800],
	[1440, 900],
	[1920, 1080],
] as const;

const PAGES = [
	"/",
	"/plus",
	"/support",
	"/changelog",
	"/privacy",
	"/terms",
	"/learn",
	"/learn/how-to-read-faster",
	"/reading-speed-test",
	"/share-link",
	"/rsvp-reader",
	"/pdf-speed-reader",
	"/spreeder-alternative",
	"/library",
	"/stats",
	"/training",
	"/training/sprints",
	"/training/chunk-width",
	"/training/course",
	"/training/course/1",
	"/account/sign-in",
	"/s",
	"/move",
];

const TEXT = Array.from(
	{ length: 120 },
	(_, i) => `Sentence ${i + 1} has a few plain words in it.`,
).join(" ");

/** The faults at every size, each named with the size it shows at. */
async function faultsAtEverySize(page: Page): Promise<string[]> {
	const found: string[] = [];
	for (const [width, height] of SIZES) {
		await page.setViewportSize({ width, height });
		await settled(page);
		for (const fault of await layoutFaults(page))
			found.push(`${width}×${height}: ${fault}`);
		if (process.env.SHOTS)
			await page.screenshot({
				path: `${process.env.SHOTS}/${test.info().title.replace(/\W+/g, "-")}-${width}.png`,
			});
	}
	return found;
}

for (const path of PAGES) {
	test(`the controls of ${path} keep clear of each other`, async ({ page }) => {
		await openHydrated(page, path);
		expect(await faultsAtEverySize(page)).toEqual([]);
	});
}

async function openReader(page: Page) {
	await openHydrated(page, "/library");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
}

for (const mode of ["RSVP", "Pacer", "Ticker", "Listen"]) {
	test(`the reader's controls keep clear of each other in ${mode}`, async ({
		page,
	}) => {
		await openReader(page);
		await page.getByRole("button", { name: mode, exact: true }).first().click();
		expect(await faultsAtEverySize(page)).toEqual([]);
	});
}

test("Quiz me fits beside Voice and in One word after Back to the sentence", async ({
	page,
}) => {
	await stubSpeech(page);
	const { seen } = await standIn(page);
	await open(page);
	await readFor(page, "03:10");
	await page.clock.fastForward("00:31");
	await readFor(page, "00:02");
	await expect(check(page)).toBeVisible();
	await expect(button(page, "Voice")).toBeVisible();
	expect(await faultsAtEverySize(page)).toEqual([]);
	await button(page, "Voice").click();
	await expect(button(page, "One word")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(await faultsAtEverySize(page)).toEqual([]);
	await check(page).click();
	await choice(page, "Quiz me").click();
	await expect(page.getByTestId("quiz-notice")).toBeVisible();
	expect(await faultsAtEverySize(page)).toEqual([]);
	await inPanel(page, "Send it and make the quiz").click();
	await expect(page.getByTestId("quiz-question")).toHaveCount(5);
	expect(seen.quiz).toHaveLength(1);
	expect(await faultsAtEverySize(page)).toEqual([]);
	await answerAll(page);
	await expect(page.getByTestId("quiz-score")).toBeVisible();
	expect(await faultsAtEverySize(page)).toEqual([]);
});

test("the reader's controls keep clear of each other beside the settings", async ({
	page,
}) => {
	await openReader(page);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	expect(await faultsAtEverySize(page)).toEqual([]);
});

test("Play has the same room on both sides at every size", async ({ page }) => {
	await openReader(page);
	for (const [width, height] of SIZES) {
		await page.setViewportSize({ width, height });
		await settled(page);
		const [before, after] = await page.evaluate(() => {
			const play = document.querySelector(".transport .play");
			if (!play) throw new Error("No Play button");
			const box = play.getBoundingClientRect();
			const others = [...document.querySelectorAll(".transport button")]
				.filter((el) => el !== play)
				.map((el) => el.getBoundingClientRect())
				.filter((b) => b.width > 0 && b.top < box.bottom && b.bottom > box.top);
			return [
				Math.min(
					...others
						.filter((b) => b.left < box.left)
						.map((b) => box.left - b.right),
				),
				Math.min(
					...others
						.filter((b) => b.left > box.left)
						.map((b) => b.left - box.right),
				),
			] as const;
		});
		expect(before, `left of Play at ${width}`).toBeGreaterThanOrEqual(4);
		expect(
			Math.abs(before - after),
			`Play off centre at ${width}`,
		).toBeLessThan(1);
	}
});

test("the site header stays on one line at every size, settings open or not", async ({
	page,
}) => {
	const lines = () =>
		page.evaluate(() => {
			const header = document.querySelector("header:has(.wordmark)");
			const logo = header?.querySelector(".wordmark")?.getBoundingClientRect();
			const nav = header?.querySelector("nav")?.getBoundingClientRect();
			if (!logo || !nav) throw new Error("No header");
			return nav.top < logo.bottom && nav.bottom > logo.top;
		});
	await openReader(page);
	for (const open of [false, true]) {
		if (open)
			await page.getByRole("button", { name: "Settings", exact: true }).click();
		for (const [width, height] of SIZES) {
			// A phone's reader has no site header.
			if (width < 861) continue;
			await page.setViewportSize({ width, height });
			await settled(page);
			expect(await lines(), `${width}, settings ${open}`).toBe(true);
		}
	}
});
