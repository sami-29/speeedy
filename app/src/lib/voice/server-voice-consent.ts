// The reader's answer to "send this text to Speeedy's voice server?", kept on this device under
// `speeedy.server-voices`. It belongs to the Account that gave it (security L2): on a shared
// device the next Account is asked again. Before it was tied to an Account it was a plain
// `true` or `false`. A `true` still counts, and is tied to the first Account it is read under,
// so a reader who agreed and is signed in is not asked again.

/** What is kept: the Accounts that agreed, and whether anyone here declined. */
export type StoredConsent = { accounts: string[]; declined?: true };

function accountsOf(stored: unknown): string[] | undefined {
	if (typeof stored !== "object" || stored === null) return undefined;
	const { accounts } = stored as { accounts?: unknown };
	return Array.isArray(accounts) &&
		accounts.every((each) => typeof each === "string")
		? accounts
		: undefined;
}

/**
 * Whether `account` agreed, and what to keep from now on. `account` undefined: this page does
 * not know who is signed in yet, so only an answer given before Accounts had one counts.
 */
export function consentFor(
	stored: unknown,
	account: string | undefined,
): { agreed: boolean; stored: unknown } {
	if (stored === true)
		return account === undefined
			? { agreed: true, stored }
			: { agreed: true, stored: { accounts: [account] } };
	const accounts = accountsOf(stored);
	return {
		agreed: account !== undefined && (accounts?.includes(account) ?? false),
		stored,
	};
}

/** What to keep once `account` answers. Without a known Account a yes is kept as before. */
export function answered(
	stored: unknown,
	account: string | undefined,
	allow: boolean,
): unknown {
	if (account === undefined) return allow;
	const others = (accountsOf(stored) ?? []).filter((each) => each !== account);
	const declined = allow
		? (stored as { declined?: true } | undefined)?.declined
		: true;
	const next: StoredConsent = {
		accounts: allow ? [...others, account] : others,
	};
	if (declined) next.declined = true;
	return next;
}

/** Someone here said no: Listen stops showing the notice on its own. */
export function noticeHidden(stored: unknown): boolean {
	return (
		stored === false ||
		(accountsOf(stored) !== undefined &&
			(stored as { declined?: true }).declined === true)
	);
}

/**
 * Someone on this device agreed. For a guess made without asking who is signed in (Training's
 * "can Listen speak here"); Listen itself asks `consentFor`.
 */
export function anyoneAgreed(stored: unknown): boolean {
	return stored === true || (accountsOf(stored)?.length ?? 0) > 0;
}
