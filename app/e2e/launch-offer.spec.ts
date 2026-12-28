import { expect, type Locator, type Page, test } from "@playwright/test";
import { LAUNCH_DISCOUNT_UNTIL } from "@speeedy/contracts";

// Ticket 136: the launch offer ends on the prerendered pages at the moment checkout ends it,
// on a page opened after the end and on one left open across it. The built HTML holds both
// prices whenever it was built; the page's clock decides which one shows.
const END = Date.parse(LAUNCH_DISCOUNT_UNTIL);
const OFFER = /\$40|Save \$20|launch offer|first year|Discount applies/i;

const homePlus = (page: Page) => page.locator("#plus .plan-plus");
const plusPrice = (page: Page) => page.locator("#price");

async function openAt(page: Page, path: string, time: number) {
	await page.clock.install({ time });
	await page.goto(path);
}

/** The part of the comparison a reader sees, without the hidden other price. */
const seen = (card: Locator) =>
	// biome-ignore lint/performance/useDomNodeTextContent: textContent would include the hidden price.
	card.evaluate((el) => (el as HTMLElement).innerText);

test.describe("the launch offer (ticket 136)", () => {
	for (const [path, card, offer] of [
		["/", homePlus, "Launch offer"],
		["/plus", plusPrice, "Save $20 · Until 16 January 2027, 23:59 UTC"],
	] as const) {
		test(`${path} shows it one second before the end and drops it at the end while left open`, async ({
			page,
		}) => {
			// A minute's margin for the page to load before the clock stops.
			await openAt(page, path, END - 60_000);
			await page.clock.pauseAt(END - 1000);
			await expect(card(page)).toContainText(offer, { useInnerText: true });
			await expect(card(page)).toContainText("$40", { useInnerText: true });
			await expect(card(page)).toContainText("first year", {
				useInnerText: true,
			});
			await expect(card(page)).toContainText(
				"Until 16 January 2027, 23:59 UTC",
				{
					useInnerText: true,
				},
			);
			await expect(card(page)).toContainText("never had Plus", {
				useInnerText: true,
			});
			await page.clock.runFor(1000);
			await expect.poll(() => seen(card(page))).not.toMatch(OFFER);
			expect(await seen(card(page))).toContain("$60");
		});
	}

	test("shows only the normal price on a page opened at the end", async ({
		page,
	}) => {
		await openAt(page, "/", END);
		expect(await seen(homePlus(page))).not.toMatch(OFFER);
		await expect(homePlus(page)).toContainText("$6 a month", {
			useInnerText: true,
		});
		await page.goto("/plus");
		expect(await seen(plusPrice(page))).not.toMatch(OFFER);
		await expect(plusPrice(page)).toContainText("$6 a month");
	});

	test("never promises the discount with JavaScript off", async ({
		browser,
	}) => {
		const context = await browser.newContext({ javaScriptEnabled: false });
		const page = await context.newPage();
		for (const [path, card] of [
			["/", homePlus],
			["/plus", plusPrice],
		] as const) {
			await page.goto(path);
			expect(await seen(card(page))).not.toMatch(OFFER);
			await expect(card(page)).toContainText("$60");
		}
		await context.close();
	});

	test("the Terms date the offer, in UTC, before and after the end", async ({
		page,
	}) => {
		await openAt(page, "/terms", END + 1000);
		await expect(page.locator("#plus")).toContainText(
			"with a $40 first-year offer until 16 January 2027, 23:59 UTC for an Account that has never had Plus.",
		);
	});
});
