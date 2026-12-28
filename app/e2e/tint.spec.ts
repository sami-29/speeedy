import { expect, type Locator, type Page, test } from "@playwright/test";
import { contrast } from "../test/contrast.ts";
import { settings } from "./settings-panel.ts";

// "s7a s7b s7c." The number is the sentence and the letter the place inside it.
const TEXT = Array.from(
	{ length: 150 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

const stage = (page: Page) => page.getByTestId("stage");
const main = (page: Page) => page.getByRole("main");

async function start(page: Page) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await page.getByRole("button", { name: "Play", exact: true }).click();
}

async function pause(page: Page) {
	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
}

type Rgba = { r: number; g: number; b: number; a: number };

/** An element's computed background colour, from either form the browser writes it in. */
async function ground(locator: Locator): Promise<Rgba> {
	const value = await locator.evaluate(
		(element) => getComputedStyle(element).backgroundColor,
	);
	const numbers = (value.match(/-?[\d.]+(e-?\d+)?/g) ?? []).map(Number);
	const [r = 0, g = 0, b = 0, a = 1] = numbers;
	const scale = value.startsWith("color(srgb") ? 255 : 1;
	return { r: r * scale, g: g * scale, b: b * scale, a };
}

const alpha = async (locator: Locator) => (await ground(locator)).a;

async function setIntensity(page: Page, percent: number) {
	const field = (await settings(page)).getByLabel(/^Intensity/);
	await field.fill(String(percent));
	await field.press("Enter");
}

/** The darkest pixel of a screenshot: the ink of the glyphs in it, on a light ground. */
async function darkest(page: Page, png: Buffer): Promise<number[]> {
	return page.evaluate(
		async (url) => {
			const image = new Image();
			image.src = url;
			await image.decode();
			const canvas = document.createElement("canvas");
			canvas.width = image.width;
			canvas.height = image.height;
			const context = canvas.getContext("2d");
			if (!context) throw new Error("no canvas");
			context.drawImage(image, 0, 0);
			const { data } = context.getImageData(0, 0, image.width, image.height);
			let found = [255, 255, 255];
			for (let i = 0; i < data.length; i += 4) {
				const pixel = [data[i], data[i + 1], data[i + 2]];
				const sum = (of: number[]) => of[0] + of[1] + of[2];
				if (sum(pixel) < sum(found)) found = pixel;
			}
			return found;
		},
		`data:image/png;base64,${png.toString("base64")}`,
	);
}

test.describe("colour tints", () => {
	test.use({ colorScheme: "light" });

	test("are offered under Comfort, off to start with, and described honestly", async ({
		page,
	}) => {
		await start(page);
		await pause(page);
		const comfort = (await settings(page)).getByRole("region", {
			name: "Comfort",
		});
		await expect(comfort.getByRole("radio")).toHaveCount(4);
		for (const name of ["None", "Peach", "Mint", "Parchment"]) {
			await expect(comfort.getByRole("radio", { name })).toBeVisible();
		}
		await expect(comfort.getByRole("radio", { name: "None" })).toBeChecked();
		await expect(comfort).toContainText("evidence");
		await expect(comfort).toContainText("weak");
		await expect(comfort).toContainText("comfort only");
		await expect(comfort).not.toContainText(/irlen|dyslex/i);
		// Nothing to set the strength of until a tint is picked.
		await expect(comfort.getByLabel(/^Intensity/)).toHaveCount(0);
		expect(await alpha(stage(page))).toBe(0);
	});

	test("apply as soon as one is picked, as strong as the intensity says", async ({
		page,
	}) => {
		await start(page);
		await pause(page);
		const panel = await settings(page);
		await panel.getByRole("radio", { name: "Peach" }).check();
		// Speeedy in light allows 0.4; the intensity starts at 60% of it.
		await expect.poll(() => alpha(stage(page))).toBeCloseTo(0.24, 2);
		expect(await ground(stage(page))).toMatchObject({
			r: expect.closeTo(255, 0),
			g: expect.closeTo(160, 0),
			b: expect.closeTo(80, 0),
		});

		await setIntensity(page, 100);
		await expect.poll(() => alpha(stage(page))).toBeCloseTo(0.4, 2);
		await setIntensity(page, 10);
		await expect.poll(() => alpha(stage(page))).toBeCloseTo(0.04, 2);

		await panel.getByRole("radio", { name: "None" }).check();
		await expect.poll(() => alpha(stage(page))).toBe(0);
	});

	test("lie beneath the text: the ink stays as dark as without one", async ({
		page,
	}) => {
		await start(page);
		await pause(page);
		const panel = await settings(page);
		await panel.getByRole("radio", { name: "Mint" }).check();
		await setIntensity(page, 100);
		await page.keyboard.press("Escape");
		await page.keyboard.press("f");
		await expect(page.locator("html")).toHaveAttribute("data-focus", "on");
		const png = await page.getByTestId("word").screenshot();
		// Speeedy's ink is #18181b. A tint over the text would lift it far above this.
		for (const channel of await darkest(page, png)) {
			expect(channel).toBeLessThanOrEqual(0x1b);
		}
	});

	test("tint the reading surface in every Reading Mode, and the whole screen in focus", async ({
		page,
	}) => {
		await start(page);
		await pause(page);
		await (await settings(page))
			.getByRole("radio", { name: "Parchment" })
			.check();
		await page.keyboard.press("Escape");

		// Paused, RSVP shows the running text; in focus, the word on its stage.
		for (const [mode, pausedId, testid] of [
			["RSVP", "paused-text", "stage"],
			["Pacer", "pacer", "pacer"],
			["Listen", "listen", "listen"],
		] as const) {
			await page
				.getByRole("group", { name: "Reading Mode" })
				.first()
				.getByRole("button", { name: mode, exact: true })
				.click();
			const paused = page.getByTestId(pausedId);
			const surface = page.getByTestId(testid);
			await expect(paused).toBeVisible();
			await expect.poll(() => alpha(paused), mode).toBeGreaterThan(0.1);
			// The chrome around it stays as it was.
			expect(await alpha(main(page)), mode).toBe(0);
			expect(await alpha(page.getByTestId("controls")), mode).toBe(0);

			await page.keyboard.press("f");
			await expect(page.locator("html")).toHaveAttribute("data-focus", "on");
			await expect.poll(() => alpha(main(page)), mode).toBeGreaterThan(0.1);
			// One layer of tint, not two: a second would be stronger than the theme allows.
			expect(await alpha(surface), mode).toBe(0);
			await page.keyboard.press("Escape");
			await expect(page.locator("html")).not.toHaveAttribute(
				"data-focus",
				"on",
			);
		}
	});

	test("reach every edge of the screen in focus, where the hidden bars were", async ({
		page,
	}) => {
		await start(page);
		await pause(page);
		await (await settings(page)).getByRole("radio", { name: "Peach" }).check();
		await page.keyboard.press("Escape");
		await page.keyboard.press("f");
		await expect(page.locator("html")).toHaveAttribute("data-focus", "on");

		const height = page.viewportSize()?.height ?? 0;
		const corner = async (y: number) =>
			darkest(
				page,
				await page.screenshot({
					animations: "disabled",
					clip: { x: 0, y, width: 60, height: 60 },
				}),
			);
		const middle = await corner(Math.round(height / 3));
		expect(await corner(0)).toEqual(middle);
		expect(await corner(height - 60)).toEqual(middle);
	});

	test("tint RSVP's paused full text", async ({ page }) => {
		await start(page);
		await pause(page);
		const panel = await settings(page);
		await panel.getByRole("radio", { name: "Peach" }).check();
		await panel.getByRole("radio", { name: "Full text" }).check();
		// The panel shows the word while it is open; closing it shows the paused view.
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("paused-text")).toBeVisible();
		await expect
			.poll(() => alpha(page.getByTestId("paused-text")))
			.toBeGreaterThan(0.1);
	});

	test("are kept on this device and in a preset, and gone on other pages", async ({
		page,
	}) => {
		await start(page);
		await pause(page);
		let panel = await settings(page);
		await panel.getByRole("radio", { name: "Mint" }).check();
		await setIntensity(page, 40);
		await panel.getByRole("textbox", { name: "Preset name" }).fill("Green");
		await panel.getByRole("button", { name: "Save current settings" }).click();

		await page.reload();
		await expect(page.getByTestId("word")).toHaveText(/\S/);
		await expect.poll(() => alpha(stage(page))).toBeCloseTo(0.16, 2);
		panel = await settings(page);
		await expect(panel.getByRole("radio", { name: "Mint" })).toBeChecked();
		await expect(panel.getByLabel(/^Intensity/)).toHaveValue("40");

		await panel.getByRole("radio", { name: "None" }).check();
		await panel.getByRole("button", { name: "Apply Green" }).click();
		await expect.poll(() => alpha(stage(page))).toBeCloseTo(0.16, 2);

		// Leaving the reader takes the tint with it.
		await page.goto("/library");
		await expect(page.locator("html")).not.toHaveAttribute("data-tint");
	});

	test("leave the text at WCAG AA in every theme at full intensity", async ({
		page,
	}) => {
		await start(page);
		await pause(page);
		await (await settings(page)).getByRole("radio", { name: "Peach" }).check();
		await setIntensity(page, 100);
		await page.keyboard.press("Escape");

		for (const theme of ["speeedy", "editorial", "cozy"]) {
			for (const scheme of ["light", "dark"]) {
				for (const tint of ["peach", "mint", "parchment"]) {
					const drawn = await page.evaluate(
						(look) => {
							const root = document.documentElement;
							root.dataset.theme = look.theme;
							root.dataset.scheme = look.scheme;
							root.dataset.tint = look.tint;
							// The built stylesheet may shorten a hex value: let the browser resolve it.
							const probe = document.body.appendChild(
								document.createElement("i"),
							);
							const token = (name: string) => {
								probe.style.color = `var(--color-${name})`;
								const parts = getComputedStyle(probe).color.match(/\d+/g) ?? [];
								return `#${parts
									.slice(0, 3)
									.map((part) => Number(part).toString(16).padStart(2, "0"))
									.join("")}`;
							};
							const drawn = {
								paper: token("paper"),
								ink: token("ink"),
								faint: token("ink-3"),
								pivot: token("red"),
							};
							probe.remove();
							return drawn;
						},
						{ theme, scheme, tint },
					);
					const tinted = await ground(stage(page));
					const name = `${theme} ${scheme} ${tint}`;
					expect(tinted.a, name).toBeGreaterThan(0.05);
					const mixed = [tinted.r, tinted.g, tinted.b]
						.map((channel, i) => {
							const under = Number.parseInt(
								drawn.paper.slice(1 + i * 2, 3 + i * 2),
								16,
							);
							return Math.round(channel * tinted.a + under * (1 - tinted.a))
								.toString(16)
								.padStart(2, "0");
						})
						.join("");
					expect(contrast(drawn.ink, `#${mixed}`), name).toBeGreaterThanOrEqual(
						4.5,
					);
					expect(
						contrast(drawn.faint, `#${mixed}`),
						name,
					).toBeGreaterThanOrEqual(4.5);
					expect(
						contrast(drawn.pivot, `#${mixed}`),
						name,
					).toBeGreaterThanOrEqual(3);
				}
			}
		}
	});
});
