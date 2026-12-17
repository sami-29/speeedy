/** The longest title the account takes. The app cuts every title to it. */
export const MAX_TITLE_LENGTH = 1_000;

/** The title, cut to what the account takes, never through the middle of a character. */
export function capTitle(title: string): string {
	if (title.length <= MAX_TITLE_LENGTH) return title;
	const cut = title.slice(0, MAX_TITLE_LENGTH);
	const last = cut.charCodeAt(cut.length - 1);
	const split = last >= 0xd800 && last <= 0xdbff;
	return (split ? cut.slice(0, -1) : cut).trimEnd();
}
