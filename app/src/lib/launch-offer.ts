import { LAUNCH_DISCOUNT_UNTIL, launchOfferOpen } from "@speeedy/contracts";

/**
 * The launch offer on prerendered pages (ticket 136). The built HTML carries both prices: the
 * normal one shows by default, so a page with no JavaScript never promises a discount that
 * has ended. Before first paint, app.html's head script marks `<html data-launch="open">`
 * while the offer runs, and the CSS in app.css swaps every `[data-offer]` element on that
 * mark, so the offer appears with no layout jump. A page left open is kept right by
 * `watchLaunchOffer`.
 */

const END = Date.parse(LAUNCH_DISCOUNT_UNTIL);

/** The longest delay a browser's setTimeout keeps; a longer one fires at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** The events after which a page that slept, or came back from the back-forward cache, checks again. */
const WAKE_EVENTS = ["visibilitychange", "pageshow", "focus"] as const;

/** Fill app.html's marker with the pre-paint check, built from the shared end moment. */
export function withLaunchScript(html: string): string {
	const check = Number.isFinite(END)
		? `if (Date.now() < ${END}) document.documentElement.dataset.launch = "open";`
		: "";
	return html.replace("/*speeedy-launch-offer*/", () => check);
}

/** Set or clear the mark the CSS reads. */
export function markLaunchOffer(open: boolean): void {
	const { dataset } = document.documentElement;
	if (open) dataset.launch = "open";
	else delete dataset.launch;
}

/**
 * Call `show` now with whether the offer runs, and again when it ends while the page stays
 * open. A timer waits for the end in steps no longer than a browser keeps, and the check runs
 * again whenever the page wakes, since a sleeping laptop holds its timers back. Returns the
 * function that stops it.
 */
export function watchLaunchOffer(
	show: (open: boolean) => void,
	wake: EventTarget[] = [document, window],
): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const check = () => {
		clearTimeout(timer);
		timer = undefined;
		const now = Date.now();
		const open = launchOfferOpen(now);
		show(open);
		if (open) timer = setTimeout(check, Math.min(END - now, LONGEST_TIMER_MS));
	};
	for (const target of wake)
		for (const type of WAKE_EVENTS) target.addEventListener(type, check);
	check();
	return () => {
		clearTimeout(timer);
		for (const target of wake)
			for (const type of WAKE_EVENTS) target.removeEventListener(type, check);
	};
}
