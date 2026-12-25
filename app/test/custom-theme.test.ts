import { describe, expect, it } from "vitest";
import { customTheme, startingColours } from "../src/lib/custom-theme.ts";
import { groundOf } from "../src/lib/reader/display/readable.ts";
import {
	TINT_COLOURS,
	TINT_INTENSITY_RANGE,
	TINTS,
} from "../src/lib/reader/tint/settings.ts";
import { contrast } from "./contrast.ts";
import {
	drawn,
	matchingBodies,
	pairs,
	readCss,
	SCHEMES,
	THEMES,
	tokensFor,
} from "./theme-tokens.ts";

const css = readCss("../src/lib/reader/tint/tint.css");
const tints = TINTS.filter((t) => t !== "none").map((tint) => {
	const match = /--tint-colour:\s*(#[0-9a-f]{6})/.exec(
		matchingBodies(css, { tint }).join(""),
	);
	if (!match) throw Error(tint);
	return match[1] as string;
});

describe("the tint colours", () => {
	it("that set the cap are the ones tint.css draws", () => {
		expect(Object.values(TINT_COLOURS)).toEqual(tints);
	});
});

function* colourSets() {
	const channels = ["00", "33", "66", "75", "80", "aa", "dd", "ff"];
	for (const r of channels) {
		for (const g of channels) {
			for (const b of channels) {
				const paper = `#${r}${g}${b}`;
				yield { paper, ink: paper, accent: paper, red: paper };
				yield {
					paper,
					ink: `#${b}${r}${g}`,
					accent: `#${g}${b}${r}`,
					red: "#de5419",
				};
			}
		}
	}
}

function checkContrast(tokens: Record<string, string>, tintMax: number) {
	const { paper } = tokens;
	for (const [fg, bg, min] of pairs) {
		const ratio = contrast(tokens[fg], tokens[bg]);
		if (!(ratio >= min)) throw Error(`${fg} on ${bg} for ${paper}: ${ratio}`);
	}
	const { min, max, step } = TINT_INTENSITY_RANGE;
	for (const tint of tints) {
		for (let intensity = min; intensity <= max; intensity += step) {
			const ground = groundOf({ paper, tint, intensity, max: tintMax });
			for (const [fg, minimum] of drawn) {
				if (!(contrast(tokens[fg], ground) >= minimum)) {
					throw Error(`${fg} on ${paper} with ${tint} at ${intensity}%`);
				}
			}
		}
	}
}

describe("Custom Theme", () => {
	it("allows a strong tint on white when every reading colour is black", () => {
		const { tintMax } = customTheme("cozy", "light", {
			paper: "#ffffff",
			ink: "#000000",
			accent: "#000000",
			red: "#000000",
		});
		expect(tintMax).toBeGreaterThan(0.5);
	});
	it("covers typed tint strengths between the stepper values", () => {
		const paper = "#da7b1c";
		const { tokens, tintMax } = customTheme("speeedy", "light", { paper });
		const ground = groundOf({
			paper,
			tint: "#50c88c",
			intensity: 11,
			max: tintMax,
		});
		expect(contrast(tokens.red, ground)).toBeGreaterThanOrEqual(3);
	});
	for (const family of THEMES) {
		for (const side of SCHEMES) {
			it(`starts from the four ${family} ${side} colours in app.css`, () => {
				const { paper, ink, accent, red } = tokensFor(family, side);
				expect(startingColours(family, side)).toEqual({
					paper,
					ink,
					accent,
					red,
				});
			});
			it(`keeps every pair readable on ${family} ${side}, even for identical picks`, () => {
				for (const picks of colourSets()) {
					const { tokens, tintMax } = customTheme(family, side, picks);
					expect(tokens.paper).toBe(picks.paper);
					expect(tintMax).toBeGreaterThanOrEqual(0);
					expect(tintMax).toBeLessThanOrEqual(1);
					checkContrast(tokens, tintMax);
				}
			});
		}
	}
});
