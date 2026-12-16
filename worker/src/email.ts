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

/** Domains that deliver to another domain's mailboxes: Gmail takes both. */
const SAME_MAILBOXES: Record<string, string> = {
	"googlemail.com": "gmail.com",
};

/**
 * The domain as mail servers read it: Unicode and full-width spellings in their ASCII
 * (punycode) form, through the WHATWG host parser, which applies UTS-46. A domain the parser
 * refuses is kept as it was written, lowercased: no mail server takes it either.
 */
function domainForm(domain: string): string {
	let ascii = domain.toLowerCase();
	try {
		ascii = new URL(`http://${domain}`).hostname;
	} catch {}
	return SAME_MAILBOXES[ascii] ?? ascii;
}

/**
 * The mailbox an address most likely reaches: lowercased, with any `+tag` and every dot of the
 * local part dropped, as Gmail reads it, and the domain in the form mail servers read
 * (`domainForm`). Only for a coarse cap on how much mail one mailbox gets: elsewhere two
 * addresses that differ in dots are different people, so this never picks an Account.
 */
export function mailboxForm(address: string): string {
	const at = address.lastIndexOf("@");
	const local = address.slice(0, at).toLowerCase().split("+")[0] ?? "";
	return `${local.replaceAll(".", "")}@${domainForm(address.slice(at + 1))}`;
}
