import { describe, expect, it } from "vitest";
import { THEME_COLORS } from "../src/lib/theme.ts";
import { contrast } from "./contrast.ts";
import {
	homePairs,
	pairs,
	SCHEMES,
	THEMES,
	tokensFor,
} from "./theme-tokens.ts";

// Every theme, light and dark, has to pass WCAG AA. This reads the colour tokens straight
// from app.css, applies the theme blocks the way the cascade would, and checks the pairs
// the app actually draws.

describe("theme contrast", () => {
	for (const theme of THEMES) {
		for (const scheme of SCHEMES) {
			it(`${theme} ${scheme} passes WCAG AA`, () => {
				const tokens = tokensFor(theme, scheme);
				const checks =
					theme === "editorial" && scheme === "light"
						? [...pairs, ...homePairs]
						: pairs;
				const failures = checks
					.map(([fg, bg, min]) => {
						expect(tokens[fg], `--color-${fg}`).toBeDefined();
						expect(tokens[bg], `--color-${bg}`).toBeDefined();
						const ratio = contrast(tokens[fg], tokens[bg]);
						return ratio < min
							? `${fg} on ${bg}: ${ratio.toFixed(2)} < ${min}`
							: null;
					})
					.filter(Boolean);
				expect(failures).toEqual([]);
			});
		}
	}

	it("draws accent ink as the accent in light, and mixed with the ink in dark", () => {
		for (const theme of THEMES) {
			const light = tokensFor(theme, "light");
			expect(light["accent-ink"]).toBe(light.accent);
		}
		expect(tokensFor("speeedy", "dark")["accent-ink"]).toBe("#8887fa");
	});

	it("gives each theme its own colours", () => {
		const grounds = THEMES.flatMap((theme) =>
			SCHEMES.map((scheme) => tokensFor(theme, scheme).paper),
		);
		expect(new Set(grounds).size).toBe(6);
	});

	it("gives the browser bar each theme's own ground", () => {
		for (const theme of THEMES) {
			for (const scheme of SCHEMES) {
				expect(THEME_COLORS[theme][scheme]).toBe(
					tokensFor(theme, scheme).paper,
				);
			}
		}
	});

	it("gives every theme a highlight colour distinct from its paper ground", () => {
		for (const theme of THEMES) {
			for (const scheme of SCHEMES) {
				const tokens = tokensFor(theme, scheme);
				expect(tokens.highlight).toBeDefined();
				expect(tokens.highlight).not.toBe(tokens.paper);
			}
		}
	});
});
