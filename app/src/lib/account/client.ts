import {
	type PlanSnapshot,
	type Surface,
	snapshotHasFeature,
} from "@speeedy/contracts";

// The app's side of sign-in and billing. Every call goes to the same-origin Worker as JSON,
// which its same-site guard requires, and carries the session cookie (`same-origin`).

async function post(
	path: string,
	body: unknown,
	fetcher: typeof fetch,
): Promise<Response | null> {
	try {
		return await fetcher(path, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			credentials: "same-origin",
		});
	} catch {
		return null;
	}
}

export type SendCodeResult =
	| "sent"
	| "rate_limited"
	| "mail_failed"
	| "challenge_failed"
	| "invalid"
	| "failed";

/** Asks for a 6-digit code at `email`, with the token from the Turnstile widget. */
export async function sendCode(
	email: string,
	turnstile: string,
	fetcher: typeof fetch = fetch,
): Promise<SendCodeResult> {
	const response = await post("/api/auth/code", { email, turnstile }, fetcher);
	switch (response?.status) {
		case 200:
			return "sent";
		case 429:
			return "rate_limited";
		case 502:
			return "mail_failed";
		case 403:
			return "challenge_failed";
		case 400:
			return "invalid";
		default:
			return "failed";
	}
}

export type VerifyResult =
	| "signed_in"
	| "wrong_code"
	| "rate_limited"
	| "invalid"
	| "failed";

/** Signs this browser in with the emailed code; the answer sets the session cookie. */
export async function verifyCode(
	email: string,
	code: string,
	surface: Surface,
	fetcher: typeof fetch = fetch,
): Promise<VerifyResult> {
	const response = await post(
		"/api/auth/verify",
		{ email, code, surface },
		fetcher,
	);
	if (!response) return "failed";
	if (response.status === 200) return "signed_in";
	if (response.status === 429) return "rate_limited";
	if (response.status === 400)
		return (await errorOf(response)) === "wrong_code"
			? "wrong_code"
			: "invalid";
	return "failed";
}

async function errorOf(response: Response): Promise<unknown> {
	try {
		return ((await response.json()) as { error?: unknown }).error;
	} catch {
		return undefined;
	}
}

/** Polar's hosts: polar.sh and its subdomains (buy., sandbox.). */
function isPolarHost(hostname: string): boolean {
	return hostname === "polar.sh" || hostname.endsWith(".polar.sh");
}

/** The URL in a billing answer, if it is one of Polar's pages the browser may be sent to. */
async function polarUrlOf(response: Response): Promise<string | null> {
	try {
		const { url } = (await response.json()) as { url?: unknown };
		if (typeof url !== "string") return null;
		const parsed = new URL(url);
		return parsed.protocol === "https:" && isPolarHost(parsed.hostname)
			? url
			: null;
	} catch {
		return null;
	}
}

export type BillingRedirect =
	| { kind: "redirect"; url: string }
	| { kind: "signed_out" }
	| { kind: "rate_limited" }
	| { kind: "failed" };

export type CheckoutResult =
	| BillingRedirect
	| { kind: "already_plus" }
	| { kind: "not_on_sale" };

/** Opens Polar's checkout for the signed-in Account, which has ticked 18+. */
export async function startCheckout(
	fetcher: typeof fetch = fetch,
): Promise<CheckoutResult> {
	const response = await post(
		"/api/billing/checkout",
		{ adult: true },
		fetcher,
	);
	if (response?.status === 409) return { kind: "already_plus" };
	if (response?.status === 403 && (await errorOf(response)) === "not_on_sale")
		return { kind: "not_on_sale" };
	return redirectOf(response);
}

export type PortalResult = BillingRedirect | { kind: "no_subscription" };

/** A fresh link into Polar's billing portal (web only). */
export async function openPortal(
	fetcher: typeof fetch = fetch,
): Promise<PortalResult> {
	const response = await post("/api/billing/portal", {}, fetcher);
	if (response?.status === 404) return { kind: "no_subscription" };
	return redirectOf(response);
}

async function redirectOf(response: Response | null): Promise<BillingRedirect> {
	if (response?.status === 401) return { kind: "signed_out" };
	if (response?.status === 429) return { kind: "rate_limited" };
	if (response?.status === 200) {
		const url = await polarUrlOf(response);
		if (url) return { kind: "redirect", url };
	}
	return { kind: "failed" };
}

/**
 * After checkout, Polar's webhook can land a little after the buyer is back. Reads the plan
 * until it unlocks Sync, Plus's first feature, up to `tries` times; false means "not
 * confirmed yet", not "failed".
 */
export async function waitForPlus(
	read: () => Promise<PlanSnapshot>,
	{
		tries = 10,
		sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
		intervalMs = 2000,
	}: {
		tries?: number;
		sleep?: (ms: number) => Promise<void>;
		intervalMs?: number;
	} = {},
): Promise<boolean> {
	for (let attempt = 0; attempt < tries; attempt++) {
		if (attempt > 0) await sleep(intervalMs);
		if (snapshotHasFeature(await read(), "sync")) return true;
	}
	return false;
}

/** Account pages sign-in may return to. Anything else goes to `/account`. */
const NEXT_PAGES = new Set(["/account", "/account/checkout"]);

/** Where to go after signing in: one of Speeedy's own account pages, never another site. */
export function nextAfterSignIn(next: string | null): string {
	return next !== null && NEXT_PAGES.has(next) ? next : "/account";
}
