/**
 * Umami v2 helpers. No-ops if the script is missing or blocked.
 * https://v2.umami.is/docs/tracker-functions
 */

declare global {
	interface Window {
		umami?: {
			track(event: string): void;
			track(
				event: string,
				data: Record<string, string | number | boolean>,
			): void;
			track(
				callback: (props: Record<string, string>) => Record<string, unknown>,
			): void;
		};
	}
}

/**
 * The route of a hash address, and nothing after it: `#/read/<text>` becomes `/read`, and a
 * hash that names no known route becomes `/`.
 * 1.x puts readers' text in the hash, so this is the only address Umami ever gets.
 */
export function routePath(hash: string): string {
	const route = hash.replace(/^#\/?/, "").split(/[/?]/)[0];
	return ROUTES.has(route) ? `/${route}` : "/";
}

/** The app's hash routes (app-shell). Anything else is reported as the landing page. */
const ROUTES = new Set([
	"app",
	"benchmark",
	"changelog",
	"donate",
	"learn",
	"privacy",
	"profile",
	"promote",
	"read",
	"reader",
	"share",
	"stats",
	"terms",
]);

type UmamiPayload = Record<string, unknown>;

function send(extra: UmamiPayload): void {
	try {
		if (!window.umami) return;
		const url = routePath(window.location.hash);
		window.umami.track((props) => ({ ...props, url, ...extra }));
	} catch {
		/* no-op */
	}
}

export function trackEvent(
	event: string,
	data?: Record<string, string | number | boolean>,
): void {
	send({ name: event, ...(data ? { data } : {}) });
}

/** Manual pageview for hash SPA routes, carrying the route only. */
export function trackPageview(path: string, title?: string): void {
	send({ url: path, ...(title ? { title } : {}) });
}

/** Coarse WPM bracket for analytics (not exact values). */
export function wpmBracket(wpm: number): string {
	if (wpm < 100) return "<100";
	if (wpm < 200) return "100-199";
	if (wpm < 300) return "200-299";
	if (wpm < 400) return "300-399";
	if (wpm < 500) return "400-499";
	if (wpm < 600) return "500-599";
	return "600+";
}

export function comprehensionBracket(pct: number): string {
	if (pct < 50) return "<50%";
	if (pct < 70) return "50-69%";
	if (pct < 90) return "70-89%";
	return "90-100%";
}
