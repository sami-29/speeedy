import { readThemeChoice } from "./saved-themes.ts";
import { DARK_QUERY, resolveScheme } from "./theme.ts";
import { paintTheme, sideColours } from "./theme-paint.ts";

const { family, appearance, active } = readThemeChoice(localStorage);
const scheme = resolveScheme(appearance, matchMedia(DARK_QUERY).matches);
paintTheme(family, scheme, active && sideColours(active, scheme));
