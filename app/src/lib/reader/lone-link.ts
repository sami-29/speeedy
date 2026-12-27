/** Pairs an address arrives wrapped in. Plain-text email uses the first. */
const WRAPPED = /^(?:<(.*)>|"(.*)"|“(.*)”)$/;

/**
 * Whether pasted text is nothing but one http or https address. Speeedy never fetches a page,
 * so such a paste has no text to read, and the paste and drop boxes say so instead of opening
 * the reader on the address's letters. Anything else opens as text, an address without a
 * scheme ("example.com/article") included.
 */
export function isLoneWebAddress(text: string): boolean {
	const trimmed = text.trim();
	const inside = WRAPPED.exec(trimmed);
	const candidate = inside?.[1] ?? inside?.[2] ?? inside?.[3] ?? trimmed;
	if (!/^https?:\/\/\S+$/i.test(candidate)) return false;
	try {
		new URL(candidate);
		return true;
	} catch {
		return false;
	}
}
