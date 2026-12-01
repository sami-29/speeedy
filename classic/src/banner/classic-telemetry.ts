import {
	createAnalytics,
	FEEDBACK_MESSAGE_MAX,
	type FeedbackResult,
} from "@speeedy/contracts";

// Classic reports to the same endpoint 2.0 does, `/api/e` on this origin, and through the same
// contract: a `$pageview` carries the route and nothing else, and a message is the 2.0
// feedback event (so it reaches PostHog as the same survey). Nothing is stored and no cookie
// is sent. 1.x's own Umami script is untouched.

/** The route a visit of Classic is counted under. 1.x's hash routes are not counted. */
const CLASSIC_ROUTE = "/classic/";

export type ClassicTelemetryOptions = {
	fetch?: typeof fetch;
	schedule?: (fn: () => void) => void;
	randomUUID?: () => string;
	/** Whether Classic runs as an installed app. */
	standalone?: () => boolean;
};

export type ClassicTelemetry = {
	/** Counts this page load as a view of `/classic`: the route only, once per load. */
	trackPageview(): void;
	/** Sends what the reader says is missing from 2.0 as a feedback message. */
	sendMissing(message: string, trap: string): Promise<FeedbackResult>;
};

const installed = (): boolean =>
	(typeof matchMedia === "function" &&
		matchMedia("(display-mode: standalone)").matches) ||
	(navigator as Navigator & { standalone?: boolean }).standalone === true;

export function createClassicTelemetry(
	options: ClassicTelemetryOptions = {},
): ClassicTelemetry {
	const analytics = createAnalytics({
		fetch: options.fetch,
		schedule: options.schedule,
		randomUUID: options.randomUUID,
	});
	const standalone = options.standalone ?? installed;
	let counted = false;

	return {
		trackPageview() {
			if (counted) return;
			counted = true;
			analytics.trackPageview(CLASSIC_ROUTE);
		},
		async sendMissing(message, trap) {
			const text = message.trim().slice(0, FEEDBACK_MESSAGE_MAX);
			if (text === "") return "failed";
			return analytics.sendFeedback(
				{
					topic: "idea",
					area: "other",
					message: text,
					app_version: "classic",
					route: "/classic",
					surface: standalone() ? "pwa" : "web",
				},
				trap,
			);
		},
	};
}

let shared: ClassicTelemetry | undefined;

/** The one telemetry for this page load. */
export function classicTelemetry(): ClassicTelemetry {
	shared ??= createClassicTelemetry();
	return shared;
}
