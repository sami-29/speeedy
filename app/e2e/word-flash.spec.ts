import { expect, type Page, test } from "@playwright/test";
import sharp from "sharp";
import { FLASH_MAX_FONT_PX } from "../src/lib/reader/display/flash.ts";
import {
	AREA_LIMIT,
	flashMasks,
	worstFieldArea,
} from "../test/flash-limits.ts";

// WCAG 2.2 SC 2.3.1 on the RSVP word, measured on rendered pixels: a long word of the widest
// capitals at the heaviest weight, played against a narrow one or against itself, must not
// light up more than a quarter of a 341 x 256 px field more than three times a second.

/** The worst word measured for the fade: eight of the widest capitals. */
const LONG = "WWWWWWWW";

type Theme = "speeedy" | "editorial" | "cozy";
type State = { data: Uint8Array; width: number; height: number };

/** The fade as a 60 Hz screen shows it, in ms; the word settles at 80. */
const FADE_STEPS = [0, 50 / 3, 100 / 3, 50, 200 / 3];
const FADE_MS = 80;

async function openWord(
	page: Page,
	theme: Theme,
	text: string,
	reader: Record<string, unknown>,
) {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.addInitScript(
		([theme, reader]) => {
			localStorage.setItem("speeedy.theme", theme as string);
			localStorage.setItem("speeedy.appearance", "light");
			localStorage.setItem(
				"speeedy.reader",
				JSON.stringify({ countdown: false, ...(reader as object) }),
			);
		},
		[theme, reader] as const,
	);
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(text.split(" ")[0] ?? "");
	await page.evaluate(() => document.fonts.ready);
}

async function shoot(page: Page): Promise<State> {
	const box = await page.getByTestId("stage").boundingBox();
	if (!box) throw new Error("no stage");
	const png = await page.screenshot({
		clip: {
			x: Math.floor(box.x),
			y: Math.floor(box.y),
			width: Math.floor(box.width),
			height: Math.floor(box.height),
		},
	});
	const { data, info } = await sharp(png)
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	return { data: new Uint8Array(data), width: info.width, height: info.height };
}

/**
 * Each state of the word: the settled word last, and before it the fade's steps when the
 * Theme flashes words. The fade is drawn still from its own keyframes, as a paused animation
 * can be captured a frame late.
 */
async function wordStates(page: Page): Promise<State[]> {
	const fade = await page.evaluate(() => {
		const word = document.querySelector<HTMLElement>('[data-testid="word"]');
		if (!word) return null;
		word.dataset.flash = "a";
		const animation = word.getAnimations()[0];
		if (!animation) return null;
		const effect = animation.effect;
		const [from] =
			effect instanceof KeyframeEffect ? effect.getKeyframes() : [];
		animation.cancel();
		word.style.animation = "none";
		return {
			opacity: Number(from?.opacity),
			scale: Number(/scale\(([\d.]+)\)/.exec(String(from?.transform))?.[1]),
			easing: from?.easing,
		};
	});
	const states: State[] = [];
	if (fade) {
		expect(fade.easing).toBe("ease");
		for (const at of FADE_STEPS) {
			await page.evaluate(
				({ at, fade }) => {
					// CSS ease, cubic-bezier(0.25, 0.1, 0.25, 1), solved for the time.
					const curve = (a: number, b: number) => (s: number) =>
						3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3;
					const x = curve(0.25, 0.25);
					let low = 0;
					let high = 1;
					for (let i = 0; i < 50; i++) {
						const mid = (low + high) / 2;
						if (x(mid) < at / 80) low = mid;
						else high = mid;
					}
					const p = curve(0.1, 1)((low + high) / 2);
					const word = document.querySelector<HTMLElement>(
						'[data-testid="word"]',
					);
					if (!word) return;
					word.style.opacity = String(fade.opacity + (1 - fade.opacity) * p);
					word.style.transform = `scale(${fade.scale + (1 - fade.scale) * p})`;
				},
				{ at, fade },
			);
			states.push(await shoot(page));
		}
		await page.evaluate(() => {
			const word = document.querySelector<HTMLElement>('[data-testid="word"]');
			word?.style.removeProperty("opacity");
			word?.style.removeProperty("transform");
		});
	}
	states.push(await shoot(page));
	return states;
}

/** The largest flashing area when the words play in turn, a Frame every `frameMs`. */
function flashArea(words: State[][], frameMs: number): number {
	const { width, height } = (words[0] as State[]).at(-1) as State;
	const frames: { t: number; data: Uint8Array }[] = [];
	for (let k = 0, t = 0; t < 2000; k++, t = k * frameMs) {
		const states = words[k % words.length] as State[];
		const settled = states.at(-1) as State;
		if (states.length === 1) {
			frames.push({ t, data: settled.data });
			continue;
		}
		FADE_STEPS.forEach((at, i) => {
			if (at < Math.min(frameMs, FADE_MS))
				frames.push({ t: t + at, data: (states[i] as State).data });
		});
		if (frameMs >= FADE_MS) frames.push({ t: t + FADE_MS, data: settled.data });
	}
	const { general, red } = flashMasks(frames, width * height);
	return Math.max(
		worstFieldArea(general, width, height),
		worstFieldArea(red, width, height),
	);
}

/** Frame lengths: 1600, 750 (the fade's own length) and 370 words a minute. */
const SPEEDS = [37.5, 80, 60_000 / 370];

for (const theme of ["speeedy", "editorial", "cozy"] as const) {
	test(`${theme}: a word change at the default text size stays within the flash area`, async ({
		browser,
	}) => {
		const words: State[][] = [];
		for (const text of [LONG, "i"]) {
			const page = await browser.newPage();
			await openWord(page, theme, text, { fontWeight: 800 });
			words.push(await wordStates(page));
			await page.close();
		}
		for (const frameMs of SPEEDS) {
			expect(flashArea(words, frameMs)).toBeLessThanOrEqual(AREA_LIMIT);
		}
	});
}

/** Text sizes a reader can pick on either side of the cap, on a 1440 px screen. */
const FADES_AT = 120;
const DRAWN_AT_ONCE_AT = 130;

/** Plays the long word again and again: its size, and how many flash animations it starts. */
async function playLongWord(page: Page, textSize: number) {
	await page.addInitScript(() => {
		const seen = { flashes: 0 };
		Object.assign(window, { seen });
		window.addEventListener("animationstart", (event) => {
			if ((event.target as HTMLElement).matches('[data-testid="word"]'))
				seen.flashes++;
		});
	});
	await openWord(page, "speeedy", `${LONG} `.repeat(40).trim(), {
		textSize,
		fontWeight: 800,
	});
	const size = await page
		.getByTestId("word")
		.evaluate((word) => Number.parseFloat(getComputedStyle(word).fontSize));
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await page.waitForTimeout(1000);
	const { flashes } = await page.evaluate(
		() => (window as unknown as { seen: { flashes: number } }).seen,
	);
	return { size, flashes };
}

test(`Speeedy fades a long heavy word at ${FADES_AT}%, within the flash area`, async ({
	browser,
	page,
}) => {
	const { size, flashes } = await playLongWord(page, FADES_AT);
	expect(size).toBeLessThanOrEqual(FLASH_MAX_FONT_PX);
	expect(flashes).toBeGreaterThan(0);
	const still = await browser.newPage();
	await openWord(still, "speeedy", LONG, {
		textSize: FADES_AT,
		fontWeight: 800,
	});
	const states = await wordStates(still);
	await still.close();
	expect(states).toHaveLength(FADE_STEPS.length + 1);
	for (const frameMs of SPEEDS) {
		// The same word again and again: only the fade changes its pixels.
		expect(flashArea([states], frameMs)).toBeLessThanOrEqual(AREA_LIMIT);
	}
});

test(`Speeedy draws a long heavy word at once from ${DRAWN_AT_ONCE_AT}%, without its fade`, async ({
	page,
}) => {
	const { size, flashes } = await playLongWord(page, DRAWN_AT_ONCE_AT);
	expect(size).toBeGreaterThan(FLASH_MAX_FONT_PX);
	expect(flashes).toBe(0);
});
