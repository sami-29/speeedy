import { customTheme } from "./custom-theme.ts";
import type { SavedTheme } from "./saved-themes.ts";
import {
	applyTheme,
	type Scheme,
	THEME_COLORS,
	type ThemeFamily,
} from "./theme.ts";

// An untouched side still uses the stylesheet, including any future changes.
export function sideColours(
	theme: Pick<SavedTheme, "family" | "picks">,
	scheme: Scheme,
) {
	const picks = theme.picks[scheme];
	if (Object.keys(picks).length)
		return customTheme(theme.family, scheme, picks);
}

export function paintTheme(
	family: ThemeFamily,
	scheme: Scheme,
	colours?: ReturnType<typeof sideColours>,
) {
	const root = document.documentElement;
	applyTheme(root, family, scheme);
	document
		.querySelector('meta[name="theme-color"]')
		?.setAttribute(
			"content",
			colours?.tokens.paper ?? THEME_COLORS[family][scheme],
		);
	if (!colours) return;
	for (const [name, value] of Object.entries(colours.tokens)) {
		root.style.setProperty(`--color-${name}`, value);
	}
	root.style.setProperty("--tint-max", String(colours.tintMax));
	return () => {
		for (const name of Object.keys(colours.tokens))
			root.style.removeProperty(`--color-${name}`);
		root.style.removeProperty("--tint-max");
	};
}
