import {
	pageviewFor,
	type Ref,
	refFor,
	type Surface,
} from "@speeedy/contracts";
import { tabStorage } from "./device-storage.ts";

/** Where this Visit runs, and the launch channel that sent the reader, read once on the first pageview. */
export type VisitContext = {
	surface: Surface;
	/** Left out when the first address had no `ref`. */
	ref?: Ref;
};

export type VisitEnv = {
	/** `location.href` of the first pageview. */
	href: string;
	/** `document.referrer`. */
	referrer: string;
	/** True for an installed app window (display-mode standalone, or iOS `navigator.standalone`). */
	standalone: boolean;
	/** True when an earlier load in this tab was the TWA. A reload drops the referrer. */
	twaEarlierInTab?: boolean;
};

/** Chrome sets the referrer of a Trusted Web Activity's first load to the Android app. */
const TWA_REFERRER = "android-app://";
/** The sessionStorage key that keeps a TWA detection across reloads of the same tab. */
const TWA_TAB_KEY = "speeedy:twa";
/**
 * The TWA marker: `ref=twa` in the address. The Android app's launch URL (ticket 68) must carry
 * it, as in `https://speeedy.app/?ref=twa`, so a load with no `android-app://` referrer and no
 * tab memory is still known to be the app. Same value as the pre-paint check in `app.html`. It is
 * never kept in localStorage, which Chrome shares with the TWA.
 */
const TWA_MARKER_REF = "twa";

function surfaceFor(
	{ href, referrer, standalone, twaEarlierInTab }: VisitEnv,
	ref: Ref | undefined,
): Surface {
	if (
		referrer.startsWith(TWA_REFERRER) ||
		twaEarlierInTab ||
		ref === TWA_MARKER_REF
	)
		return "twa";
	if (standalone) return "pwa";
	return pageviewFor(href).properties.route === "/s" ? "share-link" : "web";
}

/**
 * Reads the Visit's context from the first pageview. `cleanHref` is the address without the
 * `ref` parameter when there was one, for `history.replaceState`; every other parameter and
 * the hash stay. The raw `ref` value is not kept: only the allowlisted enum is. The TWA marker
 * stays in the address, so a later full reload with tab storage blocked is still the TWA; the
 * TWA has no address bar to show it.
 */
export function readVisit(env: VisitEnv): {
	context: VisitContext;
	cleanHref: string | undefined;
} {
	let url: URL;
	try {
		url = new URL(env.href);
	} catch {
		return {
			context: { surface: surfaceFor(env, undefined) },
			cleanHref: undefined,
		};
	}
	const ref = refFor(url.searchParams.get("ref"));
	const surface = surfaceFor(env, ref);
	if (!url.searchParams.has("ref")) {
		return { context: { surface }, cleanHref: undefined };
	}
	if (ref === TWA_MARKER_REF) {
		return { context: { surface, ref }, cleanHref: undefined };
	}
	url.searchParams.delete("ref");
	return {
		context: ref === undefined ? { surface } : { surface, ref },
		cleanHref: url.href,
	};
}

/** What the browser says about this page. */
function browserEnv(): VisitEnv {
	const standalone =
		(typeof matchMedia === "function" &&
			matchMedia("(display-mode: standalone)").matches) ||
		(navigator as Navigator & { standalone?: boolean }).standalone === true;
	return {
		href: location.href,
		referrer: document.referrer,
		standalone,
		twaEarlierInTab: tabStorage()?.getItem(TWA_TAB_KEY) === "1",
	};
}

let visit: VisitContext | undefined;

/**
 * The Visit's context. The first call reads it from the page and takes `ref` out of the
 * address (all but the TWA marker); later calls return the same context, held in memory only until the page reloads.
 * A TWA detection is also kept for the tab's session, so a reload stays `twa`.
 */
export function visitContext(): VisitContext {
	if (visit) return visit;
	const { context, cleanHref } = readVisit(browserEnv());
	visit = context;
	if (context.surface === "twa") {
		try {
			tabStorage()?.setItem(TWA_TAB_KEY, "1");
		} catch {
			// A full store: only this load is known to be the TWA.
		}
	}
	if (cleanHref) {
		try {
			history.replaceState(history.state, "", cleanHref);
		} catch {
			// The address keeps the parameter; nothing leaves because of it.
		}
	}
	return visit;
}
