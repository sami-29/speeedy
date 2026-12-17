import { readCapped } from "../body";
import { json } from "../respond";
import { type CleanEvent, validateBatch } from "./validate";

/** Far above any real batch (20 events, or one feedback message of 2,000 characters). */
const MAX_BODY_BYTES = 65_536;

/**
 * Builds the PostHog batch. The request is made from scratch: nothing from the reader's
 * request is copied, so no IP, user agent, cookie or referrer can travel with it.
 */
function toPostHog(token: string, visit: string, events: CleanEvent[]): string {
	return JSON.stringify({
		api_key: token,
		disable_geoip: true,
		batch: events.map((e) => ({
			event: e.event,
			properties: {
				...e.properties,
				schema_version: e.schemaVersion,
				distinct_id: visit,
				$process_person_profile: false,
			},
		})),
	});
}

/** Whether PostHog took the batch. Never throws. */
async function forward(host: string, body: string): Promise<boolean> {
	try {
		const response = await fetch(`${host.replace(/\/+$/, "")}/batch/`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
		});
		return response.ok;
	} catch {
		return false;
	}
}

export async function handleE(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
): Promise<Response> {
	if (request.method !== "POST")
		return json(405, { error: "method_not_allowed" }, { allow: "POST" });
	if (!env.POSTHOG_PROJECT_TOKEN) return json(503, { error: "not_configured" });
	if (
		!request.headers
			.get("content-type")
			?.toLowerCase()
			.startsWith("application/json")
	) {
		return json(415, { error: "unsupported_media_type" });
	}

	const text = await readCapped(request, MAX_BODY_BYTES);
	if (text === null) return json(413, { error: "too_large" });

	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return json(400, { error: "invalid_json" });
	}

	const checked = validateBatch(body);
	if (!checked.ok) return json(400, { error: checked.reason });

	if (checked.feedback) {
		// Spam protection for the free text, in place of Turnstile (see wrangler.jsonc): a
		// limit per IP and a honeypot. The IP is the limiter's key and nothing else.
		const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
		const { success } = await env.FEEDBACK_LIMITER.limit({ key: ip });
		if (!success) return json(429, { error: "rate_limited" });
		// A bot that filled the hidden field gets the answer a real reader gets.
		if (checked.feedback.trap !== "") return json(202, { ok: true });
	}

	const batch = toPostHog(
		env.POSTHOG_PROJECT_TOKEN,
		checked.visit,
		checked.events,
	);
	if (checked.feedback) {
		// A written message is not one event among many: the reader is waiting on it and
		// has no other copy. Say whether it got through, so the form keeps the text and
		// offers another try.
		return (await forward(env.POSTHOG_HOST, batch))
			? json(202, { ok: true })
			: json(502, { error: "forward_failed" });
	}
	// An event is answered before PostHog is: a lost one is not worth an error.
	ctx.waitUntil(forward(env.POSTHOG_HOST, batch));
	return json(202, { ok: true });
}
