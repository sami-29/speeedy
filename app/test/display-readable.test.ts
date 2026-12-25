import { describe, expect, it } from "vitest";
import { MARK_CONTRAST, TEXT_CONTRAST } from "../src/lib/colour.ts";
import {
	groundOf,
	readableColour,
} from "../src/lib/reader/display/readable.ts";
import { contrast } from "./contrast.ts";

// A colour the reader picks for quotes, asides or the ORP is kept only while it can be
// read against the ground on screen. DESIGN.md's AA Floor covers the pair actually drawn,
// so a pick that fails (or a theme change that makes it fail) falls back to the theme's.

describe("readableColour", () => {
	it("keeps a pick that passes AA on the ground", () => {
		expect(readableColour("#116611", "#eff1f1", TEXT_CONTRAST)).toBe("#116611");
	});

	it("drops a pick that is almost the ground (1:1 on Editorial light)", () => {
		expect(readableColour("#eff1f1", "#eff1f1", TEXT_CONTRAST)).toBe("");
	});

	it("drops a pick just under the line and keeps one just over it", () => {
		// #777777 is 4.48:1 on white; #767676 is 4.54:1.
		expect(contrast("#777777", "#ffffff")).toBeLessThan(4.5);
		expect(readableColour("#777777", "#ffffff", TEXT_CONTRAST)).toBe("");
		expect(readableColour("#767676", "#ffffff", TEXT_CONTRAST)).toBe("#767676");
	});

	it("judges the same pick again when the ground changes", () => {
		const pick = "#222222";
		expect(readableColour(pick, "#eff1f1", TEXT_CONTRAST)).toBe(pick);
		expect(readableColour(pick, "#111314", TEXT_CONTRAST)).toBe("");
	});

	it("holds a mark to the lower floor", () => {
		// 3.5:1 on white: fine for the large ORP letter, not for text.
		expect(contrast("#848484", "#ffffff")).toBeGreaterThan(3);
		expect(contrast("#848484", "#ffffff")).toBeLessThan(4.5);
		expect(readableColour("#848484", "#ffffff", MARK_CONTRAST)).toBe("#848484");
		expect(readableColour("#848484", "#ffffff", TEXT_CONTRAST)).toBe("");
	});

	it("passes an empty pick (the theme's colour) and an unknown ground through", () => {
		expect(readableColour("", "#eff1f1", TEXT_CONTRAST)).toBe("");
		expect(readableColour("#eff1f1", "", TEXT_CONTRAST)).toBe("#eff1f1");
	});
});

describe("groundOf", () => {
	it("is the paper when no tint is on", () => {
		expect(groundOf({ paper: "#eff1f1" })).toBe("#eff1f1");
	});

	it("mixes the tint in at its intensity times the theme's cap", () => {
		// 50% of a 0.4 cap is 20% of the tint over the paper.
		expect(
			groundOf({
				paper: "#000000",
				tint: "#ffffff",
				intensity: 50,
				max: 0.4,
			}),
		).toBe("#333333");
	});

	it("is empty when the paper is not a plain hex colour", () => {
		expect(groundOf({ paper: "" })).toBe("");
		expect(groundOf({ paper: "oklch(1 0 0)" })).toBe("");
	});
});
