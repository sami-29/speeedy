import { describe, expect, it } from "vitest";
import {
	TINT_INTENSITY_RANGE,
	TINTS,
} from "../src/lib/reader/tint/settings.ts";
import { contrast } from "./contrast.ts";
import {
	matchingBodies,
	readCss,
	SCHEMES,
	THEMES,
	tokensFor,
} from "./theme-tokens.ts";

// A tint lies beneath the reading text, so it changes the ground and leaves the ink alone.
// Each theme caps how strong it gets. This reads the tint colours and the caps from
// tint.css, mixes every tint at full intensity into every theme's ground, and holds each
// colour drawn on the reading surface to WCAG AA.

const css = readCss("../src/lib/reader/tint/tint.css");
// Quotes and asides take these colours until the reader picks their own.
const displayCss = readCss("../src/lib/reader/display/display.css");

/** The value of a custom property under `attrs`, as the cascade would leave it. */
function property(
	name: string,
	attrs: Record<string, string>,
	source: string = css,
): string {
	const values = matchingBodies(source, attrs).flatMap((body) =>
		[...body.matchAll(new RegExp(`--${name}:\\s*([^;]+);`, "g"))].map((match) =>
			match[1].trim(),
		),
	);
	const value = values.at(-1);
	if (value === undefined) {
		throw new Error(`no --${name} for ${JSON.stringify(attrs)}`);
	}
	return value;
}

/** `top` at `alpha` over `ground`, mixed in sRGB as the browser composites it. */
function over(top: string, ground: string, alpha: number): string {
	const channels = [1, 3, 5].map((i) =>
		Math.round(
			Number.parseInt(top.slice(i, i + 2), 16) * alpha +
				Number.parseInt(ground.slice(i, i + 2), 16) * (1 - alpha),
		)
			.toString(16)
			.padStart(2, "0"),
	);
	return `#${channels.join("")}`;
}

/** The colour of a token, or of a `--reading-*` default, under a theme and scheme. */
function colourOf(name: string, theme: string, scheme: string): string {
	if (name === "quote" || name === "aside") {
		return property(`reading-${name}`, { theme, scheme }, displayCss);
	}
	return tokensFor(theme, scheme)[name];
}

// [what is drawn on the reading surface, minimum]
const drawn: [string, number][] = [
	// The word, the text, the paused sentence, read words and the red a hovered link takes.
	["ink", 4.5],
	["ink-2", 4.5],
	["ink-3", 4.5],
	["red-ink", 4.5],
	// The colours quotes and asides take until the reader picks their own.
	["quote", 4.5],
	["aside", 4.5],
	// The pivot letter and the countdown (large text), the axis, the current word's rule
	// and the focus ring.
	["red", 3],
	["accent", 3],
];

const tints = TINTS.filter((tint) => tint !== "none");

describe("tint contrast", () => {
	for (const theme of THEMES) {
		for (const scheme of SCHEMES) {
			const cap = () => Number(property("tint-max", { theme, scheme }));

			for (const tint of tints) {
				it(`${tint} at full intensity keeps ${theme} ${scheme} at WCAG AA`, () => {
					const tokens = tokensFor(theme, scheme);
					const colour = property("tint-colour", { tint });
					const alpha = (cap() * TINT_INTENSITY_RANGE.max) / 100;
					const ground = over(colour, tokens.paper, alpha);
					const failures = drawn
						.map(([name, min]) => {
							const ratio = contrast(colourOf(name, theme, scheme), ground);
							return ratio < min
								? `${name} on ${ground}: ${ratio.toFixed(2)} < ${min}`
								: null;
						})
						.filter(Boolean);
					expect(failures).toEqual([]);
				});
			}

			it(`${theme} ${scheme} allows a tint strong enough to see`, () => {
				expect(cap()).toBeGreaterThanOrEqual(0.07);
				expect(cap()).toBeLessThanOrEqual(1);
				const { paper } = tokensFor(theme, scheme);
				const grounds = tints.map((tint) =>
					over(property("tint-colour", { tint }), paper, cap()),
				);
				expect(new Set([paper, ...grounds]).size).toBe(tints.length + 1);
			});
		}
	}
});
