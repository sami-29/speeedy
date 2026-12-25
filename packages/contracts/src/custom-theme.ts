/**
 * A Custom Theme as the app saves it and Sync stores it for an Account (tickets 97, 98): a
 * name, a starting Theme and the colours picked for each side. The app and the Worker hold
 * every theme to this one check. Anything else, an unknown field, a key that could reach a
 * prototype, a colour that is not `#rrggbb`, a name that is not plain text within the limit,
 * is refused, so a theme can never carry more than the reader picked.
 */

/** The starting Themes. */
export const THEME_FAMILIES = ["speeedy", "editorial", "cozy"] as const;
export type ThemeFamily = (typeof THEME_FAMILIES)[number];

/** The four colours a side holds. */
export const THEME_SWATCHES = ["paper", "ink", "accent", "red"] as const;
export type ThemeSwatch = (typeof THEME_SWATCHES)[number];

/** The colours picked for one side. A colour not picked comes from the starting Theme. */
export type ThemeSide = Partial<Record<ThemeSwatch, string>>;

export type CustomTheme = {
	name: string;
	family: ThemeFamily;
	picks: { light: ThemeSide; dark: ThemeSide };
};

export const MAX_THEME_NAME = 40;

/** A theme's id, as the app makes them (`crypto.randomUUID()`). */
const THEME_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Control characters, line breaks and half an emoji: never part of a name. */
const NOT_TEXT = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/** What a deleted theme's setting holds, so the delete reaches every device and stays. */
export const DELETED_THEME = Object.freeze({ deleted: true as const });

/** Each theme is its own synced setting, under this prefix and its id. */
export const THEME_KEY_PREFIX = "customTheme:";

/** Never an id, though the pattern allows them: each names part of every object's prototype. */
const PROTOTYPE_NAMES = new Set(["__proto__", "constructor", "prototype"]);

export const isThemeId = (id: unknown): id is string =>
	typeof id === "string" && THEME_ID.test(id) && !PROTOTYPE_NAMES.has(id);

export const themeKey = (id: string) => `${THEME_KEY_PREFIX}${id}`;

/** The id a setting key names, or undefined when it is not a valid Custom Theme key. */
export function themeIdOf(key: string): string | undefined {
	if (!key.startsWith(THEME_KEY_PREFIX)) return undefined;
	const id = key.slice(THEME_KEY_PREFIX.length);
	return isThemeId(id) ? id : undefined;
}

/**
 * Plain data with exactly these own keys: `required` all present, nothing beyond `optional`.
 * Every own key counts, hidden or symbol, and none may be a getter.
 */
function exactly(
	value: unknown,
	required: readonly string[],
	optional: readonly string[] = [],
): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return false;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	const keys = Reflect.ownKeys(value);
	return (
		keys.every(
			(key) =>
				typeof key === "string" &&
				(required.includes(key) || optional.includes(key)) &&
				"value" in (Object.getOwnPropertyDescriptor(value, key) ?? {}),
		) && required.every((key) => keys.includes(key))
	);
}

export function isThemeName(name: unknown): name is string {
	return (
		typeof name === "string" &&
		name.length > 0 &&
		name.length <= MAX_THEME_NAME &&
		name === name.trim() &&
		!NOT_TEXT.test(name)
	);
}

/** A plain `#rrggbb` colour: the one form a colour takes before it goes into a style. */
export const isHexColour = (value: unknown): value is string =>
	typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

const isSide = (side: unknown): side is ThemeSide =>
	exactly(side, [], THEME_SWATCHES) && Object.values(side).every(isHexColour);

export function isCustomTheme(value: unknown): value is CustomTheme {
	return (
		exactly(value, ["name", "family", "picks"]) &&
		isThemeName(value.name) &&
		THEME_FAMILIES.some((family) => family === value.family) &&
		exactly(value.picks, ["light", "dark"]) &&
		isSide(value.picks.light) &&
		isSide(value.picks.dark)
	);
}

export const isDeletedTheme = (value: unknown): boolean =>
	exactly(value, ["deleted"]) && value.deleted === true;

/**
 * A name as the reader typed it, made one the check accepts (or blank): what is not text
 * becomes a space, the ends are trimmed, and it is cut to the limit without splitting a
 * character.
 */
export function cleanThemeName(raw: string): string {
	const text = raw
		.replace(/\p{Cs}/gu, "")
		.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
		.trim();
	let name = "";
	for (const char of text) {
		if (name.length + char.length > MAX_THEME_NAME) break;
		name += char;
	}
	return name.trimEnd();
}

/**
 * Two names are the same name when this matches: case and Unicode composition aside. The
 * same on every device and browser, so devices settle a clash the same way.
 */
export const themeNameKey = (name: string) =>
	name.normalize("NFC").toLowerCase();
