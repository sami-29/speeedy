// A theme is a family (the look) plus an appearance (light, dark, or whatever the system
// says). The root element carries both as `data-theme` and `data-scheme`; app.css does the
// rest. src/app.html repeats readChoice and resolveScheme in plain JS for the first paint,
// with LEGACY_THEMES written into it at build time (theme-inline.ts); test/theme.test.ts
// holds the two together.

export const THEME_FAMILIES = ["speeedy", "editorial", "cozy"] as const;
export type ThemeFamily = (typeof THEME_FAMILIES)[number];

export const APPEARANCES = ["system", "light", "dark"] as const;
export type Appearance = (typeof APPEARANCES)[number];

export type Scheme = "light" | "dark";

export const THEME_STORAGE_KEY = "speeedy.theme";
export const APPEARANCE_STORAGE_KEY = "speeedy.appearance";

export const DEFAULT_FAMILY: ThemeFamily = "speeedy";

export const DARK_QUERY = "(prefers-color-scheme: dark)";

// The page ground of each theme, for the browser bar (`<meta name="theme-color">`).
export const THEME_COLORS: Record<ThemeFamily, Record<Scheme, string>> = {
	speeedy: { light: "#f3f3f8", dark: "#1a2027" },
	editorial: { light: "#eff1f1", dark: "#111314" },
	cozy: { light: "#dce6de", dark: "#1c1714" },
};

const isFamily = (value: string | null): value is ThemeFamily =>
	(THEME_FAMILIES as readonly (string | null)[]).includes(value);

const isAppearance = (value: string | null): value is Appearance =>
	(APPEARANCES as readonly (string | null)[]).includes(value);

/**
 * Theme names saved before the families were renamed, and what each reads as now. The
 * appearance applies only when none was saved. Night was Paper in dark; Paper is Editorial;
 * the old Classic family is the Speeedy look. This is the one table: the pre-paint script in
 * app.html gets it written in at build time.
 */
export const LEGACY_THEMES: Readonly<
	Record<string, { family: ThemeFamily; appearance?: Scheme }>
> = {
	night: { family: "editorial", appearance: "dark" },
	paper: { family: "editorial" },
	classic: { family: "speeedy" },
};

/** Reads the two saved values, old theme names included. */
export function readChoice(
	theme: string | null,
	appearance: string | null,
): { family: ThemeFamily; appearance: Appearance } {
	const legacy =
		theme !== null && Object.hasOwn(LEGACY_THEMES, theme)
			? LEGACY_THEMES[theme]
			: undefined;
	const family = legacy?.family ?? (isFamily(theme) ? theme : DEFAULT_FAMILY);
	if (isAppearance(appearance)) return { family, appearance };
	return { family, appearance: legacy?.appearance ?? "system" };
}

export const resolveScheme = (
	appearance: Appearance,
	systemDark: boolean,
): Scheme =>
	appearance === "system" ? (systemDark ? "dark" : "light") : appearance;

export function applyTheme(
	root: { dataset: Record<string, string | undefined> },
	family: ThemeFamily,
	scheme: Scheme,
): void {
	root.dataset.theme = family;
	root.dataset.scheme = scheme;
}
