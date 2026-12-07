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
