import { TURNSTILE_ACTION } from "@speeedy/contracts";

/**
 * The site key of the Turnstile widget for speeedy.app. It is public; the widget's secret is
 * the Worker's TURNSTILE_SECRET_KEY. The widget accepts speeedy.app only, so sign-in works on
 * no other host, and the Worker checks siteverify's hostname and action (worker/src/auth.ts).
 */
export const TURNSTILE_SITE_KEY = "0x4AAAAAAGp_j3YSWZ05VUEJ";

/** Cloudflare's dummy site keys: 1x, 2x or 3x, then zeros and two letters. */
export function isDummySiteKey(key: string): boolean {
	return /^[123]x0{20}[A-Z]{2}$/.test(key);
}

const SCRIPT_URL =
	"https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface RenderOptions {
	sitekey: string;
	size: "normal" | "compact";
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
		// The normal widget is 300px wide, more than a narrow phone has between gutters.
		size: container.clientWidth < 300 ? "compact" : "normal",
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
