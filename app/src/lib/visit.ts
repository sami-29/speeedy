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

function surfaceFor({
	href,
	referrer,
	standalone,
	twaEarlierInTab,
}: VisitEnv): Surface {
	if (referrer.startsWith(TWA_REFERRER) || twaEarlierInTab) return "twa";
	if (standalone) return "pwa";
	return pageviewFor(href).properties.route === "/s" ? "share-link" : "web";
}

/**
 * Reads the Visit's context from the first pageview. `cleanHref` is the address without the
 * `ref` parameter when there was one, for `history.replaceState`; every other parameter and
 * the hash stay. The raw `ref` value is not kept: only the allowlisted enum is.
 */
export function readVisit(env: VisitEnv): {
	context: VisitContext;
	cleanHref: string | undefined;
} {
	const surface = surfaceFor(env);
	let url: URL;
	try {
		url = new URL(env.href);
	} catch {
		return { context: { surface }, cleanHref: undefined };
	}
	if (!url.searchParams.has("ref")) {
		return { context: { surface }, cleanHref: undefined };
	}
	const ref = refFor(url.searchParams.get("ref"));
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
 * address; later calls return the same context, held in memory only until the page reloads.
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
