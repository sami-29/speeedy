import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";
import { settings } from "./settings-panel.ts";
import { chooseTheme, type Family } from "./theme.ts";

// A Theme changes colours, type, surface and motion values, never the structure: every screen
// is built once and works the same in every Theme.

const TEXT = `Reading in one structure. ${"Another word follows here. ".repeat(40)}`;

async function readPaused(page: Page) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await expect(
		page.getByRole("button", { name: "Play", exact: true }),
	).toBeVisible();
}

const SCREENS: { name: string; open: (page: Page) => Promise<void> }[] = [
	{ name: "reader", open: readPaused },
	{
		name: "reader settings",
		open: async (page) => {
			await readPaused(page);
			await settings(page);
		},
	},
	...[
		["Library", "/library"],
		["Stats", "/stats"],
		["Training", "/training"],
	].map(([name, path]) => ({
		name: name as string,
		open: async (page: Page) => {
			await page.goto(path as string);
			await expect(page.locator("main h1")).toBeVisible();
		},
	})),
];

/**
 * Every control on screen, in page order, with the centre of its box. With `prose` false, a
 * link inside running text is left out: it moves as each Theme's face wraps the line.
 */
async function controls(page: Page, { prose = true } = {}) {
	await page.evaluate(() => document.fonts.ready);
	await settled(page);
	return page.evaluate(
		(prose) =>
			[
				...document.querySelectorAll<HTMLElement>(
					'a[href], button, input, select, textarea, summary, [role="slider"]',
				),
			]
				.filter(
					(el) =>
						el.checkVisibility({ visibilityProperty: true }) &&
						!el.closest("[popover]") &&
						(prose || !el.matches(":is(p, li, dd, td) a")),
				)
				.map((el) => {
					const box = el.getBoundingClientRect();
					const region = el.closest("form, section, nav, header, footer, main");
					return {
						// The block it is in, so a gap that holds running text can be told apart.
						region: region
							? `${region.tagName} ${[...document.querySelectorAll(region.tagName)].indexOf(region)}`
							: "",
						name: [
							el.tagName,
							el.getAttribute("aria-label") ?? el.id,
							el.textContent?.trim().slice(0, 40),
						].join(" | "),
						x: box.x + box.width / 2,
						y: box.y + box.height / 2,
					};
				}),
		prose,
	);
}

async function axe(page: Page) {
	await settled(page);
	const results = await new AxeBuilder({ page })
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
		.analyze();
	expect(results.violations).toEqual([]);
}

// A face runs a little wider or narrower than another, so a control may shift by less than its
// own height from the one before it (text that wraps once more adds up down a long page). A
// change of layout moves it by far more.
const IN_PLACE = 40;

for (const appearance of ["Light", "Dark"] as const) {
	test.describe(`switching to Editorial in ${appearance.toLowerCase()}`, () => {
		for (const screen of SCREENS) {
			test(`keeps every control of the ${screen.name} in place and passes axe`, async ({
				page,
			}) => {
				// Two scans of a whole screen.
				test.slow();
				await page.setViewportSize({ width: 1440, height: 900 });
				await screen.open(page);
				await chooseTheme(page, { theme: "Speeedy", appearance });
				const before = await controls(page);
				await axe(page);

				await chooseTheme(page, { theme: "Editorial (experimental)" });
				const after = await controls(page);
				expect(after.map((control) => control.name)).toEqual(
					before.map((control) => control.name),
				);
				const moved = after.flatMap((control, i) => {
					const was = before[i] as (typeof before)[number];
					const previous = after[i - 1] ?? control;
					const previousWas = before[i - 1] ?? was;
					const across = control.x - was.x;
					const down = control.y - previous.y - (was.y - previousWas.y);
					return Math.abs(across) > IN_PLACE || Math.abs(down) > IN_PLACE
						? [{ name: control.name, across, down }]
						: [];
				});
				expect(moved).toEqual([]);
				await axe(page);
			});
		}
	});
}

// Public pages have no Theme menu: they wear the saved Theme, and keep one structure in each.
for (const path of ["/", "/reading-speed-test", "/learn", "/privacy"]) {
	test(`keeps every control of ${path} in place in every Theme`, async ({
		page,
	}) => {
		test.slow();
		await page.setViewportSize({ width: 1440, height: 900 });
		const look = async (family: Family) => {
			await page.evaluate((theme) => {
				localStorage.setItem("speeedy.theme", theme);
			}, family);
			await page.reload();
			expect(
				await page.evaluate(() => document.documentElement.dataset.theme),
			).toBe(family);
			return controls(page, { prose: false });
		};
		// The live word demo shows a new word on its own: hold it still to measure.
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.goto(path);
		const before = await look("speeedy");
		for (const family of ["editorial", "cozy"] as const) {
			const after = await look(family);
			expect(after.map((control) => control.name)).toEqual(
				before.map((control) => control.name),
			);
			const moved = after.flatMap((control, i) => {
				const was = before[i] as (typeof before)[number];
				const previous = after[i - 1] ?? control;
				const previousWas = before[i - 1] ?? was;
				const across = control.x - was.x;
				// Running text between two blocks is as tall as the Theme's face sets it, so the
				// gap is held only between controls of one block.
				const down =
					control.region === previous.region
						? control.y - previous.y - (was.y - previousWas.y)
						: 0;
				return Math.abs(across) > IN_PLACE || Math.abs(down) > IN_PLACE
					? [{ family, name: control.name, across, down }]
					: [];
			});
			expect(moved).toEqual([]);
		}
	});
}

for (const theme of ["Speeedy", "Editorial (experimental)"] as const) {
	test(`in ${theme} a page's heading sits over its content, not beside it`, async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto("/library");
		await chooseTheme(page, { theme });
		for (const path of ["/library", "/stats", "/training"]) {
			await page.goto(path);
			const heading = page.locator("main h1");
			await expect(heading).toBeVisible();
			await page.evaluate(() => document.fonts.ready);
			await settled(page);
			const placed = await heading.evaluate((h1) => {
				const title = h1.getBoundingClientRect();
				let next = h1.nextElementSibling;
				while (next && next.getBoundingClientRect().height === 0) {
					next = next.nextElementSibling;
				}
				const content = (next as Element).getBoundingClientRect();
				return {
					indent: Math.abs(title.left - content.left),
					above: title.bottom <= content.top + 1,
					align: getComputedStyle(h1).textAlign,
				};
			});
			expect(placed.indent, path).toBeLessThanOrEqual(1);
			expect(placed.above, path).toBe(true);
			expect(placed.align, path).not.toBe("right");
		}
	});
}

/** A CSS colour as the browser paints it, whatever form its computed value takes. */
const painted = (page: Page, colour: string) =>
	page.evaluate((value) => {
		const context = document
			.createElement("canvas")
			.getContext("2d") as CanvasRenderingContext2D;
		context.fillStyle = value;
		context.fillRect(0, 0, 1, 1);
		return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
	}, colour);

// Speeedy's indigo; in dark it is mixed 70/30 with the ink, or it would not read on slate.
for (const [colorScheme, accentInk] of [
	["light", [66, 42, 213]],
	["dark", [137, 135, 250]],
] as const) {
	test(`accent text and thin accent strokes use accent ink in Speeedy ${colorScheme}`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme });
		await readPaused(page);
		const panel = await settings(page);
		const link = panel.getByRole("link", { name: "Open Speeedy Classic" });
		await link.focus();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(link).toBeFocused();
		const drawn = await link.evaluate((el) => {
			const style = getComputedStyle(el);
			return { text: style.color, ring: style.outlineColor };
		});
		for (const colour of [drawn.text, drawn.ring]) {
			const [r, g, b] = await painted(page, colour);
			expect(Math.abs((r as number) - accentInk[0])).toBeLessThanOrEqual(1);
			expect(Math.abs((g as number) - accentInk[1])).toBeLessThanOrEqual(1);
			expect(Math.abs((b as number) - accentInk[2])).toBeLessThanOrEqual(1);
		}
		await axe(page);
	});
}
