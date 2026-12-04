const MAX_TAG_LENGTH = 35;

/** The primary language subtag of a valid BCP 47 tag, or null. `und` is not a language. */
export function normalizeLanguageTag(tag: unknown): string | null {
	if (typeof tag !== "string") return null;
	const trimmed = tag.trim();
	if (trimmed.length === 0 || trimmed.length > MAX_TAG_LENGTH) return null;
	try {
		const canonical = Intl.getCanonicalLocales(trimmed)[0];
		const primary = canonical?.split("-")[0]?.toLowerCase();
		if (!primary || primary === "und" || primary.length > 3) return null;
		return primary;
	} catch {
		return null;
	}
}

/**
 * The language a stored Session records: exactly what `normalizeLanguageTag` gives for a
 * document (`en`, never `en-GB`, `EN`, `eng` or `iw`, and never `und`), so equal languages
 * compare equal.
 */
export const isSessionLanguage = (value: unknown): value is string =>
	typeof value === "string" && normalizeLanguageTag(value) === value;
