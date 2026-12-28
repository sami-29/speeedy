import { NEWSLETTER_PAGES, type NewsletterPage } from "@speeedy/contracts";

/**
 * Whether a signup can actually go through. The Worker needs a real Buttondown token; until it
 * has one every submit fails, so the form stays off every page. Set this to true the day the
 * token is on the Worker, and the footer form and the full blocks return with it.
 */
export const NEWSLETTER_OPEN = true;

/**
 * The reading surfaces: routes that put a reader in front of text, and the Library, where
 * reading starts (ADR 0001 counts it as one). The newsletter form never appears on them,
 * as a footer or as anything else.
 */
export const READING_ROUTES = [
	"/reader",
	"/library",
	"/training",
	"/s",
] as const;

/**
 * Pages that carry the full signup block themselves, so the layout leaves its compact
 * footer form off them. `/plus` uses it to tell readers when checkout opens.
 */
export const FULL_BLOCK_ROUTES = [
	"/support",
	"/plus",
	"/about",
	"/changelog",
] as const;

/** Account pages with one job (signing in, paying, deleting), which carry no form at all. */
const FOCUSED_ACCOUNT_ROUTES = [
	"/account/sign-in",
	"/account/checkout",
	"/account/delete",
	"/account/email-revert",
] as const;

const under = (pathname: string, route: string): boolean =>
	pathname === route || pathname.startsWith(`${route}/`);

/** Whether the layout shows the compact footer form on this path (no locale prefix). */
export const showsFooterForm = (pathname: string): boolean =>
	NEWSLETTER_OPEN &&
	![...READING_ROUTES, ...FULL_BLOCK_ROUTES, ...FOCUSED_ACCOUNT_ROUTES].some(
		(route) => under(pathname, route),
	);

/** The `page` value a signup sent from this path carries. Never the path itself. */
export function newsletterPageFor(pathname: string): NewsletterPage {
	if (pathname === "/") return "home";
	for (const page of NEWSLETTER_PAGES) {
		if (page !== "home" && page !== "other" && under(pathname, `/${page}`))
			return page;
	}
	return "other";
}

export type SignupResult = "sent" | "rate_limited" | "failed";

/**
 * Posts the signup to the same-origin Worker. The browser never talks to Buttondown, and
 * `credentials: "omit"` keeps any cookie out of the request.
 */
export async function sendSignup(
	signup: {
		email: string;
		building: boolean;
		page: NewsletterPage;
		website: string;
	},
	fetcher: typeof fetch = fetch,
): Promise<SignupResult> {
	try {
		const response = await fetcher("/api/newsletter", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(signup),
			credentials: "omit",
			referrerPolicy: "no-referrer",
		});
		if (response.status === 200) return "sent";
		return response.status === 429 ? "rate_limited" : "failed";
	} catch {
		return "failed";
	}
}
