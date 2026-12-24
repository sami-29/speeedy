import { HttpResponse } from "msw";

/** Where posthog-node 6 sends events (Capture V1), under the test host. */
export const POSTHOG_CAPTURE_URL = "https://posthog.test/i/v1/analytics/events";

/** Capture V1's answer when it takes every event in the batch. */
export const acceptAll = () => HttpResponse.json({ results: {} });

/** The event options Capture V1 moved out of properties, by their old property names. */
const LEGACY_PROPERTIES: Record<string, string> = {
	process_person_profile: "$process_person_profile",
	cookieless_mode: "$cookieless_mode",
	disable_skew_correction: "$ignore_sent_at",
	product_tour_id: "$product_tour_id",
};

// biome-ignore lint/suspicious/noExplicitAny: the fake endpoint keeps whatever arrives
export type CapturedEvent = Record<string, any> & {
	event: string;
	distinct_id: string;
	// biome-ignore lint/suspicious/noExplicitAny: event properties are free-form
	properties: Record<string, any>;
};

/** One Capture V1 request, in the shape the tests assert on: the token and the events. */
export type CapturedBatch = { api_key: string; batch: CapturedEvent[] };

/**
 * Reads a Capture V1 request: gunzips the body, takes the project token from the bearer
 * header, and folds each event's options back into its properties under their old names
 * (`process_person_profile` → `$process_person_profile`), so one assertion covers both.
 */
export async function readCapture(request: {
	headers: Headers;
	body: ReadableStream<Uint8Array> | null;
}): Promise<CapturedBatch> {
	const gzipped = request.headers.get("content-encoding") === "gzip";
	const body =
		gzipped && request.body
			? request.body.pipeThrough(new DecompressionStream("gzip"))
			: request.body;
	const json = (await new Response(body).json()) as {
		batch: (CapturedEvent & { options?: Record<string, unknown> })[];
	};
	const token = (request.headers.get("authorization") ?? "").replace(
		/^Bearer /,
		"",
	);
	return {
		api_key: token,
		batch: json.batch.map(({ options = {}, ...event }) => {
			const legacy: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(options)) {
				const name = LEGACY_PROPERTIES[key];
				if (name) legacy[name] = value;
			}
			return { ...event, properties: { ...event.properties, ...legacy } };
		}),
	};
}
