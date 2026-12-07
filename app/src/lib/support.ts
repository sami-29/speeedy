import type { Surface } from "@speeedy/contracts";

/** The Ko-fi page for one-time tips (0% fee on tips; wayfinder ticket 53). */
export const KOFI_URL = "https://ko-fi.com/speeedy";

/** The public repository, for the "star it on GitHub" way to help. */
export const REPO_URL = "https://github.com/sami-29/speeedy";

/**
 * Which money links `/support` shows. The Android app (a Trusted Web Activity) carries no
 * payment UI, so it hides both the Ko-fi tip and the line to Plus.
 */
export function supportLinks(surface: Surface): {
	tip: boolean;
	plus: boolean;
} {
	const paid = surface !== "twa";
	return { tip: paid, plus: paid };
}

/**
 * The Thanks line on `/support`: names only, never amounts or avatars, added by hand when
 * someone who tipped asks (wayfinder ticket 53). It starts with 1.x's one verified donor.
 */
export const SUPPORTERS: readonly string[] = ["Steven C. Matthews"];

/**
 * What Plus pages show on a surface. Google Play's payments policy keeps the Android app (a
 * Trusted Web Activity) free of prices, checkout and the billing portal; it gets plain text
 * pointing to speeedy.app instead. Checkout opens only once Plus is on sale (ticket 71), and
 * the sign-in link for those who already have Plus comes with it.
 */
export function plusOffer(
	surface: Surface,
	onSale: boolean,
): { price: boolean; checkout: boolean; portal: boolean; signIn: boolean } {
	const paid = surface !== "twa";
	const sells = paid && onSale;
	return { price: paid, checkout: sells, portal: paid, signIn: sells };
}
