import { LEGACY_THEMES } from "./theme.ts";

/** Where app.html's pre-paint script takes the old-name table. Valid JS as it stands: `{}`. */
const MARKER = "/*speeedy-legacy-themes*/{}";

/** Writes LEGACY_THEMES into the pre-paint script, so the page and readChoice share one table. */
export function withThemeTable(html: string): string {
	// A function, so `$` in the table is never read as a replacement pattern.
	return html.replace(MARKER, () => JSON.stringify(LEGACY_THEMES));
}
