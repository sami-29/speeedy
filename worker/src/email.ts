const MAX_EMAIL_LENGTH = 254;
/** One address, no spaces, one `@` and a dot in the domain. The mail provider does the strict check. */
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

/** The address with its surrounding spaces trimmed, or undefined when it is not one. */
export function emailAddress(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length <= MAX_EMAIL_LENGTH && EMAIL.test(trimmed)
		? trimmed
		: undefined;
}
