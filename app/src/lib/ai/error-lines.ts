import type { AiErrorCode } from "@speeedy/contracts";

/**
 * The one plain line for each way Quiz me can stop, as the id of its message
 * (`quiz_line_<id>`). Each is true for its cause alone, so a reader is never told the wrong
 * thing, and none sends a reader to buy Plus: a failed plan check or refusal could be about a
 * reader who already pays.
 */
export type LineId =
	| "offline"
	| "signed_out"
	| "plus_required"
	| "adult_required"
	| "consent_required"
	| "permission_stale"
	| "unavailable"
	| "request_refused"
	| "too_long"
	| "language"
	| "limit"
	| "failure_limit"
	| "in_flight"
	| "rate_limited"
	| "paused"
	| "failed"
	| "timeout"
	| "unknown";

export type Line = {
	id: LineId;
	/** Whether trying again can work, so a button offers it. */
	retry: boolean;
	/** A link the line offers. Only ever the Account, never a sale. */
	link?: "account";
};

export const ERROR_LINES: Record<AiErrorCode | "offline" | "unknown", Line> = {
	offline: { id: "offline", retry: true },
	unknown: { id: "unknown", retry: true },
	unsupported_media_type: { id: "request_refused", retry: false },
	cross_site: { id: "request_refused", retry: false },
	bad_request: { id: "request_refused", retry: false },
	signed_out: { id: "signed_out", retry: false, link: "account" },
	plus_required: { id: "plus_required", retry: false, link: "account" },
	adult_required: { id: "adult_required", retry: false },
	ai_consent_required: { id: "consent_required", retry: false },
	ai_permission_stale: { id: "permission_stale", retry: false },
	ai_unavailable: { id: "unavailable", retry: false },
	text_too_long: { id: "too_long", retry: false },
	language_unsupported: { id: "language", retry: false },
	ai_limit_reached: { id: "limit", retry: false },
	ai_failure_limit: { id: "failure_limit", retry: false },
	too_many_in_flight: { id: "in_flight", retry: true },
	rate_limited: { id: "rate_limited", retry: true },
	ai_budget_paused: { id: "paused", retry: false },
	ai_failed: { id: "failed", retry: true },
	ai_timeout: { id: "timeout", retry: true },
};

/** The line for a failure, or the plain "something went wrong" one for any other. */
export function lineFor(failure: string): Line {
	return Object.hasOwn(ERROR_LINES, failure)
		? ERROR_LINES[failure as keyof typeof ERROR_LINES]
		: ERROR_LINES.unknown;
}
