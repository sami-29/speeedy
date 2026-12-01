import {
	checkEvent,
	checkException,
	EXCEPTION_EVENT,
	EXCEPTION_SCHEMA_VERSION,
	FEEDBACK_EVENT,
	toPostHogException,
	toPostHogSurvey,
} from "@speeedy/contracts";
import { ALLOWLIST } from "./allowlist";

export const MAX_EVENTS_PER_BATCH = 20;

/** A Visit ID is a random id the app makes on load; no other shape is accepted. */
const VISIT_ID = /^[A-Za-z0-9-]{8,64}$/;

export interface CleanEvent {
	event: string;
	schemaVersion: number;
	properties: Record<string, unknown>;
}

/** Set when the batch is a feedback message: what the form's honeypot field held. */
export interface Feedback {
	trap: string;
}

export type Validation =
	| { ok: true; visit: string; events: CleanEvent[]; feedback?: Feedback }
	| { ok: false; reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reject(reason: string): Validation {
	return { ok: false, reason };
}

/**
 * A checked registry event as PostHog is to receive it: a micro-survey answer or a feedback
 * message becomes a `survey sent` response, everything else goes as it is.
 */
function forPostHog(event: CleanEvent): CleanEvent {
	const survey = toPostHogSurvey(
		event.event,
		event.properties,
		crypto.randomUUID(),
	);
	return survey ? { ...event, ...survey } : event;
}

/** Checks a whole batch against the allowlist. One bad event rejects the batch. */
export function validateBatch(body: unknown): Validation {
	if (!isObject(body)) return reject("body_not_object");
	if (typeof body.visit !== "string" || !VISIT_ID.test(body.visit))
		return reject("bad_visit");
	const { events } = body;
	if (!Array.isArray(events) || events.length === 0) return reject("no_events");
	if (events.length > MAX_EVENTS_PER_BATCH) return reject("too_many_events");

	// A feedback message travels alone with its honeypot field, so each one is counted
	// against the rate limit and can be dropped without losing anything else.
	let feedback: Feedback | undefined;
	if (events.some((item) => isObject(item) && item.event === FEEDBACK_EVENT)) {
		if (events.length !== 1) return reject("feedback_not_alone");
		if (typeof body.website !== "string") return reject("bad_feedback");
		feedback = { trap: body.website };
	}

	const clean: CleanEvent[] = [];
	for (const item of events) {
		if (!isObject(item)) return reject("bad_event");
		if (
			Object.keys(item).some((key) => key !== "event" && key !== "properties")
		) {
			return reject("bad_event");
		}
		if (typeof item.event !== "string") return reject("unknown_event");
		if (item.event === EXCEPTION_EVENT) {
			// An error report has its own fixed shape (frames and a code), not a registry entry.
			const report = checkException(item.properties);
			if (!report.ok) return reject(report.reason);
			clean.push({
				event: EXCEPTION_EVENT,
				schemaVersion: EXCEPTION_SCHEMA_VERSION,
				properties: toPostHogException(report.properties),
			});
			continue;
		}
		const checked = checkEvent(ALLOWLIST, item.event, item.properties);
		if (!checked.ok) return reject(checked.reason);
		clean.push(
			forPostHog({
				event: item.event,
				schemaVersion: checked.schemaVersion,
				properties: checked.properties,
			}),
		);
	}
	return { ok: true, visit: body.visit, events: clean, feedback };
}
