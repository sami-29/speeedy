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

/**
 * The mailbox an address most likely reaches: lowercased, with any `+tag` and every dot of the
 * local part dropped, as Gmail reads it. Only for a coarse cap on how much mail one mailbox
 * gets: elsewhere two addresses that differ in dots are different people, so this never picks
 * an Account.
 */
export function mailboxForm(address: string): string {
	const lower = address.toLowerCase();
	const at = lower.lastIndexOf("@");
	const local = lower.slice(0, at).split("+")[0] ?? "";
	return `${local.replaceAll(".", "")}${lower.slice(at)}`;
}
