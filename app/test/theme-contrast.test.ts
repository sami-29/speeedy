import { describe, expect, it } from "vitest";
import { THEME_COLORS } from "../src/lib/theme.ts";
import { contrast } from "./contrast.ts";
import { SCHEMES, THEMES, tokensFor } from "./theme-tokens.ts";

// Every theme, light and dark, has to pass WCAG AA. This reads the colour tokens straight
// from app.css, applies the theme blocks the way the cascade would, and checks the pairs
// the app actually draws.

// [foreground, background, minimum]
const pairs: [string, string, number][] = [
	["ink", "paper", 4.5],
	["paper", "ink", 4.5],
	["ink-2", "paper", 4.5],
	["ink-3", "paper", 4.5],
	["ink", "paper-2", 4.5],
	["ink-2", "paper-2", 4.5],
	["ink-3", "paper-2", 4.5],
	["red-ink", "paper", 4.5],
	["on-red", "red", 4.5],
	["on-accent", "accent", 4.5],
	["on-accent", "accent-hover", 4.5],
	// Accent text sits on the ground; on the second ground accent ink draws strokes only.
	["accent-ink", "paper", 4.5],
	["accent-ink", "paper-2", 3],
	// Non-text marks: the reading position, focus rings, the primary action's edge.
	["red", "paper", 3],
	["accent", "paper", 3],
];

describe("theme contrast", () => {
	for (const theme of THEMES) {
		for (const scheme of SCHEMES) {
			it(`${theme} ${scheme} passes WCAG AA`, () => {
				const tokens = tokensFor(theme, scheme);
				const failures = pairs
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
});
