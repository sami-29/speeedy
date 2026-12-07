import { json } from "./respond";

/**
 * Refuses a state-changing request that a page on another site could have sent, or returns
 * null to let it through. A cross-site form can post `text/plain` with no preflight, so the
 * body must be JSON, and the browser's `Origin` must be the Worker's own. Every route that
 * signs someone in or acts for a signed-in Account runs this first.
 */
export function refuseCrossSite(request: Request): Response | null {
	if (
		!request.headers
			.get("content-type")
			?.toLowerCase()
			.startsWith("application/json")
	)
		return json(415, { error: "unsupported_media_type" });
	if (request.headers.get("origin") !== new URL(request.url).origin)
		return json(403, { error: "cross_site" });
	return null;
}
