import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
	APPEARANCE_STORAGE_KEY,
	applyTheme,
	DEFAULT_FAMILY,
	LEGACY_THEMES,
	readChoice,
	resolveScheme,
	THEME_COLORS,
	THEME_STORAGE_KEY,
} from "../src/lib/theme.ts";
import { withThemeScript } from "../src/lib/theme-inline.ts";

describe("readChoice", () => {
	it("follows the system with the default family when nothing is saved", () => {
		expect(readChoice(null, null)).toEqual({
			family: DEFAULT_FAMILY,
			appearance: "system",
		});
	});

	it("reads each saved family and appearance", () => {
		expect(readChoice("speeedy", "light")).toEqual({
			family: "speeedy",
			appearance: "light",
		});
		expect(readChoice("cozy", "dark")).toEqual({
			family: "cozy",
			appearance: "dark",
		});
		expect(readChoice("editorial", "system")).toEqual({
			family: "editorial",
			appearance: "system",
		});
	});

	it("starts on Speeedy", () => {
		expect(DEFAULT_FAMILY).toBe("speeedy");
	});

	it("reads the old Night choice as Editorial in dark", () => {
		expect(readChoice("night", null)).toEqual({
			family: "editorial",
			appearance: "dark",
		});
		// A later appearance choice wins over the old Night value.
		expect(readChoice("night", "light")).toEqual({
			family: "editorial",
			appearance: "light",
		});
	});

	it("reads the old Paper family as Editorial, and the old Classic family as Speeedy", () => {
		expect(readChoice("paper", null)).toEqual({
			family: "editorial",
			appearance: "system",
		});
		expect(readChoice("paper", "dark")).toEqual({
			family: "editorial",
			appearance: "dark",
		});
		expect(readChoice("classic", "light")).toEqual({
			family: "speeedy",
			appearance: "light",
		});
		expect(readChoice("classic", null)).toEqual({
			family: "speeedy",
			appearance: "system",
		});
	});

	it("maps every old theme name in one table", () => {
		expect(LEGACY_THEMES).toEqual({
			night: { family: "editorial", appearance: "dark" },
			paper: { family: "editorial" },
			classic: { family: "speeedy" },
		});
	});

	it("does not read a name off the object prototype as an old theme", () => {
		expect(readChoice("constructor", null)).toEqual({
			family: DEFAULT_FAMILY,
			appearance: "system",
		});
	});

	it("ignores values it does not know", () => {
		expect(readChoice("sepia", "dim")).toEqual({
			family: DEFAULT_FAMILY,
			appearance: "system",
		});
	});
});

describe("resolveScheme", () => {
	it("follows the system only when the appearance is system", () => {
		expect(resolveScheme("system", true)).toBe("dark");
		expect(resolveScheme("system", false)).toBe("light");
		expect(resolveScheme("light", true)).toBe("light");
		expect(resolveScheme("dark", false)).toBe("dark");
	});
});

describe("applyTheme", () => {
	it("sets the family and the scheme on the root element", () => {
		const root = { dataset: {} as Record<string, string | undefined> };
		applyTheme(root, "cozy", "dark");
		expect(root.dataset).toEqual({ theme: "cozy", scheme: "dark" });
		applyTheme(root, "editorial", "light");
		expect(root.dataset).toEqual({ theme: "editorial", scheme: "light" });
	});

	it("has a browser bar colour for every family and scheme", () => {
		for (const family of ["speeedy", "editorial", "cozy"] as const) {
			for (const scheme of ["light", "dark"] as const) {
				expect(THEME_COLORS[family][scheme]).toMatch(/^#[0-9a-f]{6}$/);
			}
		}
		expect(THEME_COLORS.speeedy.light).toBe("#f3f3f8");
		expect(THEME_COLORS.editorial.light).toBe("#eff1f1");
	});

	it("stores the choice locally under two keys", () => {
		expect(THEME_STORAGE_KEY).toBe("speeedy.theme");
		expect(APPEARANCE_STORAGE_KEY).toBe("speeedy.appearance");
	});
});

// The pre-paint script in app.html uses the same reader as the app so the
// first paint is right. Run it against fakes and hold it to the TypeScript.
describe("the pre-paint script in app.html", () => {
	const template = readFileSync(
		new URL("../src/app.html", import.meta.url),
		"utf8",
	);
	// The page as served: hooks.server.ts bundles the theme reader into it.
	const html = withThemeScript(template);
	const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

	function run(
		pathname: string,
		saved: Record<string, string>,
		systemDark: boolean,
	) {
		const dataset: Record<string, string> = {};
		runInNewContext(script, {
			localStorage: { getItem: (key: string) => saved[key] ?? null },
			location: { pathname },
			matchMedia: (query: string) => ({
				matches: query === "(prefers-color-scheme: dark)" && systemDark,
			}),
			document: { documentElement: { dataset } },
		});
		return { ...dataset };
	}

	it("is in the page", () => {
		expect(script).toContain("speeedy.theme");
	});

	it("gets the old-name table from theme.ts, not a copy", () => {
		expect(template).not.toContain('"night"');
		for (const key of Object.keys(LEGACY_THEMES)) expect(script).toContain(key);
	});

	const cases: [string | undefined, string | undefined, boolean][] = [
		[undefined, undefined, false],
		[undefined, undefined, true],
		["night", undefined, false],
		["night", "light", true],
		["paper", undefined, true],
		["paper", "light", true],
		["classic", undefined, true],
		["classic", "dark", false],
		["constructor", undefined, false],
		["speeedy", undefined, true],
		["editorial", "dark", false],
		["cozy", "light", true],
		["cozy", "system", true],
		["sepia", "dim", true],
	];

	for (const [theme, appearance, systemDark] of cases) {
		it(`matches the app for ${theme}/${appearance} with a ${systemDark ? "dark" : "light"} system`, () => {
			const saved: Record<string, string> = {};
			if (theme) saved["speeedy.theme"] = theme;
			if (appearance) saved["speeedy.appearance"] = appearance;
			const choice = readChoice(theme ?? null, appearance ?? null);
			const expected = {
				theme: choice.family,
				scheme: resolveScheme(choice.appearance, systemDark),
			};
			expect(run("/reader", saved, systemDark)).toEqual(expected);
			expect(run("/de/library/abc", saved, systemDark)).toEqual(expected);
		});
	}

	it("locks public pages to the Editorial light theme", () => {
		const saved = { "speeedy.theme": "cozy", "speeedy.appearance": "dark" };
		const editorialLight = { theme: "editorial", scheme: "light" };
		expect(run("/", saved, false)).toEqual(editorialLight);
		expect(run("/plus", saved, true)).toEqual(editorialLight);
		expect(run("/learn/what-is-rsvp", saved, false)).toEqual(editorialLight);
		expect(run("/privacy", saved, false)).toEqual(editorialLight);
		expect(run("/", {}, true)).toEqual(editorialLight);
	});

	it("survives blocked storage", () => {
		const dataset: Record<string, string> = {};
		expect(() =>
			runInNewContext(script, {
				localStorage: {
					getItem: () => {
						throw new Error("blocked");
					},
				},
				location: { pathname: "/reader" },
				matchMedia: () => ({ matches: false }),
				document: { documentElement: { dataset } },
			}),
		).not.toThrow();
	});
});

import { customTheme } from "../src/lib/custom-theme.ts";
import { THEMES_KEY } from "../src/lib/saved-themes.ts";

it("paints the same custom tokens, tint and browser bar before hydration, even offline", () => {
	const saved = {
		id: "a",
		name: "Linen",
		family: "cozy" as const,
		picks: {
			light: { paper: "#fffbee", ink: "#ffffff" },
			dark: { paper: "#102030" },
		},
	};
	const html = withThemeScript(
		readFileSync(new URL("../src/app.html", import.meta.url), "utf8"),
	);
	const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
	for (const side of ["light", "dark"] as const) {
		const properties: Record<string, string> = {};
		let bar = "";
		const storage: Record<string, string> = {
			[THEMES_KEY]: JSON.stringify({ saved: [saved], activeId: saved.id }),
		};
		runInNewContext(script, {
			document: {
				documentElement: {
					dataset: {},
					style: {
						setProperty: (key: string, value: string) => {
							properties[key] = value;
						},
					},
				},
				querySelector: () => ({
					setAttribute: (_: string, value: string) => {
						bar = value;
					},
				}),
			},
			location: { pathname: "/account/sign-in" },
			matchMedia: () => ({ matches: side === "dark" }),
			localStorage: { getItem: (key: string) => storage[key] ?? null },
		});
		const { tokens, tintMax } = customTheme(
			saved.family,
			side,
			saved.picks[side],
		);
		expect(bar).toBe(saved.picks[side].paper);
		expect(properties["--tint-max"]).toBe(String(tintMax));
		for (const [key, value] of Object.entries(tokens))
			expect(properties[`--color-${key}`]).toBe(value);
	}
});
