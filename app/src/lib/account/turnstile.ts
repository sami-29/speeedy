import { TURNSTILE_ACTION } from "@speeedy/contracts";

/**
 * The Turnstile widget's site key. This is Cloudflare's test key, which always passes, until
 * the production domain and its widget exist (ticket 71). The Worker's secret must be the
 * matching key's pair, or every send-code call fails its check.
 */
export const TURNSTILE_SITE_KEY = "1x00000000000000000000AA";

const SCRIPT_URL =
	"https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface RenderOptions {
	sitekey: string;
	action: string;
	callback: (token: string) => void;
	"expired-callback": () => void;
	"error-callback": () => void;
}

export interface Turnstile {
	render(container: HTMLElement, options: RenderOptions): string;
	reset(widgetId: string): void;
	remove(widgetId: string): void;
}

declare global {
	interface Window {
		turnstile?: Turnstile;
	}
}

let loading: Promise<Turnstile> | undefined;

/** Loads Cloudflare's script once, only on the page that signs in. */
function loadTurnstile(): Promise<Turnstile> {
	loading ??= new Promise<Turnstile>((resolve, reject) => {
		if (window.turnstile) return resolve(window.turnstile);
		const script = document.createElement("script");
		script.src = SCRIPT_URL;
		script.async = true;
		script.onload = () =>
			window.turnstile
				? resolve(window.turnstile)
				: reject(new Error("turnstile"));
		script.onerror = () => {
			loading = undefined;
			script.remove();
			reject(new Error("turnstile"));
		};
		document.head.append(script);
	});
	return loading;
}

/**
 * Renders the challenge into `container`. `onToken` gets each fresh token, and null when the
 * token expires or the challenge fails. Returns a reset (a token works once) and a cleanup.
 */
export async function mountTurnstile(
	container: HTMLElement,
	onToken: (token: string | null) => void,
): Promise<{ reset: () => void; remove: () => void }> {
	const turnstile = await loadTurnstile();
	const id = turnstile.render(container, {
		sitekey: TURNSTILE_SITE_KEY,
		action: TURNSTILE_ACTION,
		callback: onToken,
		"expired-callback": () => onToken(null),
		"error-callback": () => onToken(null),
	});
	return {
		reset: () => {
			onToken(null);
			turnstile.reset(id);
		},
		remove: () => turnstile.remove(id),
	};
}
