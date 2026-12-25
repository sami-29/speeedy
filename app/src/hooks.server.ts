import type { Handle } from "@sveltejs/kit/hooks";
import { withLegacyScript } from "#lib/legacy/inline.ts";
import { paraglideMiddleware } from "#lib/paraglide/server.js";
import { withThemeScript } from "#lib/theme-inline.ts";

const NOINDEX = '<meta name="robots" content="noindex" />';

// Runs at build time to prerender, not on a server. It sets the page language, writes the
// first-paint script into the app shell (theme-inline.ts), and puts
// `noindex` into the HTML of every client-only app route (and the fallback page), because
// those shells have no server-rendered <svelte:head> to carry it.
export const handle: Handle = ({ event, resolve }) =>
	paraglideMiddleware(event.request, ({ locale }) => {
		const appRoute = !event.route.id || event.route.id.startsWith("/(app)");
		return resolve(event, {
			transformPageChunk: ({ html }) =>
				withThemeScript(withLegacyScript(html, event.url.pathname), appRoute)
					.replace("%paraglide.lang%", locale)
					.replace("</head>", appRoute ? `${NOINDEX}</head>` : "</head>"),
		});
	});
