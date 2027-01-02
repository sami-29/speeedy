/**
 * The analytics event registry: the one list of what Speeedy may send to analytics.
 *
 * Every event declares its properties as enums, bounded numbers or booleans, plus a schema
 * version. Free text is allowed only on a client event of kind `survey`. The app's typed send
 * function, the Worker's `/api/e` allowlist, the published event list and the privacy test
 * cases are all derived from `EVENTS`, so a new event cannot leak data by accident.
 */

import {
	DAYS_SINCE_FIRST_BUCKETS,
	FILE_FORMATS,
	LIFETIME_SESSIONS_BUCKETS,
	PARSE_FAILURE_REASONS,
	REFS,
	SESSION_SOURCES,
	SURFACES,
} from "./activation.ts";
import {
	AI_KINDS,
	AI_OUTCOMES,
	BAD_QUESTION_REASONS,
	QUIZ_SCORE_BANDS,
} from "./ai-service.ts";
import { GOAL_MINUTES_BUCKETS, STREAK_DAYS_BUCKETS } from "./daily-goal.ts";
import {
	experimentProps,
	FLAGS,
	type FlagName,
	type FlagRegistry,
} from "./flags.ts";
import { LISTEN_LANGUAGES } from "./listen.ts";
import { NEWSLETTER_PAGES, NEWSLETTER_TOPICS } from "./newsletter.ts";
import { PLAN_IDS } from "./plans.ts";
import {
	APP_VERSION_MAX,
	choiceValues,
	DISAPPOINTMENT_CHOICES,
	FEEDBACK_AREA_CHOICES,
	FEEDBACK_MESSAGE_MAX,
	FEEDBACK_TOPIC_CHOICES,
	FOUND_CHOICES,
	NEXT_CHOICES,
	READING_CHOICES,
	VOICE_RATING_CHOICES,
} from "./surveys.ts";

export type PropSpec = { optional?: boolean } & (
	| { kind: "enum"; values: readonly string[] }
	| { kind: "int"; min: number; max: number }
	| { kind: "bool" }
	| { kind: "text"; max: number }
);

export interface EventDef {
	/** `client` events arrive through `/api/e`; `server` events are sent by the Worker. */
	origin: "client" | "server";
	/** Only a `survey` event may carry free text. */
	kind: "product" | "survey";
	schemaVersion: number;
	description: string;
	props: Readonly<Record<string, PropSpec>>;
}

export type EventRegistry = Readonly<Record<string, EventDef>>;

/** Route patterns a pageview may carry. Anything else is sent as `other`. */
export const ROUTES = [
	"/",
	"/reader",
	"/library",
	"/stats",
	"/training",
	"/training/course",
	"/training/course/[lesson]",
	"/training/sprints",
	"/training/chunk-width",
	"/s",
	"/account/[page]",
	"/reading-speed-test",
	"/pdf-speed-reader",
	"/epub-speed-reader",
	"/adhd-reading-tool",
	"/text-to-speech-reader",
	"/spreeder-alternative",
	"/learn",
	"/learn/[slug]",
	"/share-link",
	"/support",
	"/plus",
	"/privacy",
	"/privacy/events",
	"/terms",
	"/changelog",
	// 1.x, served as its own app at /classic/. Its hash routes are not counted, only the visit.
	"/classic",
	"other",
] as const;

export type Route = (typeof ROUTES)[number];

/** The two quiet Plus lines: after a finished Listen Session, and in the Library. */
export const PLUS_LINES = ["listen-voices", "library-sync"] as const;

export type PlusLine = (typeof PLUS_LINES)[number];

const answer = { kind: "bool", optional: true } as const;

/** A micro-survey: one enum answer and nothing else. */
function microSurvey<const V extends string>(description: string, values: V[]) {
	return {
		origin: "client",
		kind: "survey",
		schemaVersion: 1,
		description,
		props: { answer: { kind: "enum", values } },
	} as const;
}

const DECLARED_EVENTS = {
	$pageview: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A page or screen was opened. Carries the route pattern only: no query, no hash, no title.",
		props: { route: { kind: "enum", values: ROUTES } },
	},
	feature_survey_answered: {
		origin: "client",
		kind: "survey",
		schemaVersion: 1,
		description:
			"One answer sheet of the feature survey: a yes or no per idea, what the reader reads, and an optional own idea in free text.",
		props: {
			// The 11 ideas of the 1.x feature survey, each a yes or no.
			idea_listen_voices: answer,
			idea_sync: answer,
			idea_browser_button: answer,
			idea_speed_training: answer,
			idea_comprehension_check: answer,
			idea_photo_to_text: answer,
			idea_read_later: answer,
			idea_focus_settings: answer,
			idea_classroom: answer,
			idea_bilingual: answer,
			idea_ai_help: answer,
			// The one free-text property; only the survey form sends it.
			own_idea: { kind: "text", max: 500, optional: true },
			reads: {
				kind: "enum",
				optional: true,
				values: [
					"articles",
					"books",
					"papers",
					"documents",
					"fiction",
					"news",
					"other",
				],
			},
		},
	},
	survey_found: microSurvey(
		"The answer to the one-question survey 'How did you find Speeedy?', asked once after a first minute of reading. One fixed choice.",
		choiceValues(FOUND_CHOICES),
	),
	survey_reading: microSurvey(
		"The answer to the one-question survey 'What are you mainly reading?', asked once after the third Session. One fixed choice.",
		choiceValues(READING_CHOICES),
	),
	survey_disappointment: microSurvey(
		"The answer to the one-question survey 'How would you feel if Speeedy disappeared?', asked once after the fifth Session. One fixed choice.",
		choiceValues(DISAPPOINTMENT_CHOICES),
	),
	survey_voice_rating: microSurvey(
		"A rating of the on-device voice, asked once after the reader has listened to it. One fixed choice.",
		choiceValues(VOICE_RATING_CHOICES),
	),
	survey_next: microSurvey(
		"The answer to the one-question survey 'What should Speeedy add next?', asked once, after the tenth Session or of a Plus subscriber. One fixed choice.",
		choiceValues(NEXT_CHOICES),
	),
	feedback_sent: {
		origin: "client",
		kind: "survey",
		schemaVersion: 1,
		description:
			"A feedback message a reader typed and sent: what it is about, which part of Speeedy, the message itself, and the app version, route and surface it was sent from. No email address, and no document text unless the reader typed it in.",
		props: {
			topic: { kind: "enum", values: choiceValues(FEEDBACK_TOPIC_CHOICES) },
			area: { kind: "enum", values: choiceValues(FEEDBACK_AREA_CHOICES) },
			// Free text, from the feedback form only.
			message: { kind: "text", max: FEEDBACK_MESSAGE_MAX },
			app_version: { kind: "text", max: APP_VERSION_MAX },
			route: { kind: "enum", values: ROUTES },
			surface: { kind: "enum", values: SURFACES },
		},
	},
	daily_goal_met: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader's reading for the day reached their Daily Goal. Carries the goal and the Streak as buckets only, never exact numbers, a date or any text.",
		props: {
			goal_minutes: { kind: "enum", values: GOAL_MINUTES_BUCKETS },
			streak_days: { kind: "enum", values: STREAK_DAYS_BUCKETS },
		},
	},
	lesson_started: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description: "A reader started a Lesson. Only the Lesson number is sent.",
		props: { lesson: { kind: "int", min: 1, max: 7 } },
	},
	lesson_finished: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description: "A reader finished a Lesson. Only the Lesson number is sent.",
		props: { lesson: { kind: "int", min: 1, max: 7 } },
	},
	check_shown: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"The Check yourself button was offered, counted once for each part read. Nothing else is sent.",
		props: {},
	},
	check_opened: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader opened Check yourself, counted once for each part read. Nothing else is sent.",
		props: {},
	},
	check_finished: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader showed the text again in Check yourself, counted once for each part read. Carries which way they chose (typing, filling in blanks or just thinking) and nothing about what they wrote, how much, or how it compared.",
		props: { way: { kind: "enum", values: ["type", "blanks", "think"] } },
	},
	quiz_finished: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader left Quiz me after answering, counted once for each quiz. Carries how much was right as a band (up to 40%, 41 to 79%, 80 to 99% or all) and nothing about the questions, the answers or the text.",
		props: { score_band: { kind: "enum", values: QUIZ_SCORE_BANDS } },
	},
	quiz_bad_question: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader threw a question out of their Quiz me score. Carries the reason they chose (wrong answer, unclear or not in the text) and nothing about the question or the text.",
		props: { reason: { kind: "enum", values: BAD_QUESTION_REASONS } },
	},
	listen_start: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader started Listen on a text. Carries the text's language as one of a fixed list (`other` for the rest) and which view was on the page at the first Play, the full text or one word (left out by an older open app). Nothing else: no voice, no title, no text.",
		props: {
			document_language: { kind: "enum", values: LISTEN_LANGUAGES },
			view: { kind: "enum", values: ["fulltext", "word"], optional: true },
		},
	},
	session_started: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reading Session started. Carries where the text came from, the surface Speeedy runs on, the launch channel from the first address (only from a fixed list, otherwise `other`, and left out when there was none), whether this is the first month of reading this device has not yet counted, and two buckets the device works out from its own Sessions: days since the first Session and lifetime Sessions. No date, no count, no text.",
		props: {
			source: { kind: "enum", values: SESSION_SOURCES },
			surface: { kind: "enum", values: SURFACES },
			ref: { kind: "enum", values: REFS, optional: true },
			first_this_month: { kind: "bool" },
			days_since_first: { kind: "enum", values: DAYS_SINCE_FIRST_BUCKETS },
			lifetime_sessions: { kind: "enum", values: LIFETIME_SESSIONS_BUCKETS },
		},
	},
	theme_editor_opened: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader opened the Custom Theme editor, to make a theme or edit one. A count only: no colour, no name and no starting Theme.",
		props: {},
	},
	theme_saved: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A Custom Theme was saved. Sent only when the save worked. A count only: no colour, no name and no starting Theme.",
		props: {},
	},
	plus_line_shown: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A quiet Plus line was shown after a finished Listen Session or in the Library. Carries only which line was shown, never the text, title or document.",
		props: { line: { kind: "enum", values: PLUS_LINES } },
	},
	plus_line_pressed: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader pressed the link to Plus on a quiet Plus line. Carries only which line was pressed, never the text, title or document.",
		props: { line: { kind: "enum", values: PLUS_LINES } },
	},
	file_uploaded: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A file was opened and read. Carries its format as one of a fixed list (`other` for the rest): no name, no size, no word count, no text.",
		props: { format: { kind: "enum", values: FILE_FORMATS } },
	},
	parse_failed: {
		origin: "client",
		kind: "product",
		schemaVersion: 1,
		description:
			"A file could not be read. Carries the reason as one of a fixed list: no name, no message, no text.",
		props: { reason: { kind: "enum", values: PARSE_FAILURE_REASONS } },
	},
	checkout_started: {
		origin: "server",
		kind: "product",
		schemaVersion: 1,
		description:
			"The Worker opened a hosted checkout for the Plus plan, which offers annual and monthly. Carries only whether the launch price was offered.",
		props: { offer: { kind: "enum", values: ["launch", "standard"] } },
	},
	newsletter_signup: {
		origin: "server",
		kind: "product",
		schemaVersion: 1,
		description:
			"A reader asked to join the newsletter and the signup was passed on for confirmation. Carries the topic and the page of the form only, never the address.",
		props: {
			topic: { kind: "enum", values: NEWSLETTER_TOPICS },
			page: { kind: "enum", values: NEWSLETTER_PAGES },
		},
	},
	voice_request: {
		origin: "server",
		kind: "product",
		schemaVersion: 1,
		description:
			"A Server Voice request handled by the Worker. Carries only its outcome enum, never the sentence text, the voice or the Account.",
		props: {
			outcome: {
				kind: "enum",
				values: [
					"ok",
					"warm",
					"budget_paused",
					"quota_exceeded",
					"too_many_in_flight",
					"too_many_timeouts",
					"account_changed",
					"rate_limited",
					"timeout",
					"upstream_error",
					"bad_request",
				],
			},
		},
	},
	ai_action: {
		origin: "server",
		kind: "product",
		schemaVersion: 1,
		description:
			"An AI action (Quiz me, or a Catch me up reminder) handled by the Worker. Carries only which kind it was, which plan the Account is on and its outcome, never the text sent, the answer, the model's output or the Account.",
		props: {
			kind: { kind: "enum", values: AI_KINDS },
			plan: { kind: "enum", values: PLAN_IDS },
			outcome: { kind: "enum", values: AI_OUTCOMES },
		},
	},
} as const satisfies EventRegistry;

/** The `exp_<flag>` enums, one per declared flag, typed from `FLAGS`. */
type ExperimentProps = {
	readonly [N in FlagName as `exp_${N}`]: {
		readonly kind: "enum";
		readonly optional: true;
		readonly values: (typeof FLAGS)[N]["variants"];
	};
};

type WithExperiments<E> = {
	readonly [N in keyof E]: E[N] extends { origin: "client"; props: infer P }
		? Omit<E[N], "props"> & { readonly props: P & ExperimentProps }
		: E[N];
};

/**
 * Adds the `exp_<flag>` enums to every client event, so an event can report which variants
 * were active. Server events do not know a device's flags and get none.
 */
export function withExperiments(
	events: EventRegistry,
	flags: FlagRegistry,
): EventRegistry {
	const extra = experimentProps(flags);
	return Object.fromEntries(
		Object.entries(events).map(([name, def]) => [
			name,
			def.origin === "client"
				? { ...def, props: { ...def.props, ...extra } }
				: def,
		]),
	);
}

/** The registry the app, the Worker and the tests all use: declared events plus `exp_` enums. */
export const EVENTS = withExperiments(
	DECLARED_EVENTS,
	FLAGS,
) as WithExperiments<typeof DECLARED_EVENTS>;

export type EventName = keyof typeof DECLARED_EVENTS;

export type ClientEventName = {
	[N in EventName]: (typeof DECLARED_EVENTS)[N]["origin"] extends "client"
		? N
		: never;
}[EventName];

export type ServerEventName = Exclude<EventName, ClientEventName>;

type ValueOf<P> = P extends { kind: "enum"; values: readonly (infer V)[] }
	? V
	: P extends { kind: "int" }
		? number
		: P extends { kind: "bool" }
			? boolean
			: string;

type OptionalKeys<P> = {
	[K in keyof P]: P[K] extends { optional: true } ? K : never;
}[keyof P];

type PropsOf<P> = {
	-readonly [K in Exclude<keyof P, OptionalKeys<P>>]: ValueOf<P[K]>;
} & {
	-readonly [K in OptionalKeys<P>]?: ValueOf<P[K]>;
};

/** The properties an event may carry, typed from its declaration. */
export type EventProps<N extends EventName> = PropsOf<
	(typeof EVENTS)[N]["props"]
>;

const NAME = /^\$?[a-z][a-z0-9_]*$/;
const PROP_NAME = /^[a-z][a-z0-9_]*$/;
const ENUM_VALUE = /^[A-Za-z0-9_./[\]:-]{1,64}$/;
const MAX_TEXT = 2000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Checks the registry's own rules. An empty list means the registry is sound. */
export function registryProblems(registry: EventRegistry): string[] {
	const problems: string[] = [];
	for (const [name, def] of Object.entries(registry)) {
		const at = (message: string) => problems.push(`${name}: ${message}`);
		if (!NAME.test(name)) at("bad event name");
		if (!isRecord(def)) {
			at("not an object");
			continue;
		}
		if (def.origin !== "client" && def.origin !== "server")
			at("origin must be client or server");
		if (def.kind !== "product" && def.kind !== "survey")
			at("kind must be product or survey");
		if (!Number.isInteger(def.schemaVersion) || def.schemaVersion < 1)
			at("schemaVersion must be a positive integer");
		if (typeof def.description !== "string" || def.description.trim() === "")
			at("description is required");
		if (!isRecord(def.props)) {
			at("props must be an object");
			continue;
		}
		for (const [prop, spec] of Object.entries(def.props)) {
			const where = (message: string) => at(`${prop}: ${message}`);
			if (!PROP_NAME.test(prop)) where("bad property name");
			if (!isRecord(spec)) {
				where("not an object");
				continue;
			}
			switch (spec.kind) {
				case "enum": {
					const values: unknown = spec.values;
					if (!Array.isArray(values) || values.length === 0) {
						where("enum needs at least one value");
						break;
					}
					if (new Set(values).size !== values.length)
						where("enum values repeat");
					for (const value of values) {
						if (typeof value !== "string" || !ENUM_VALUE.test(value))
							where(`bad enum value ${JSON.stringify(value)}`);
					}
					break;
				}
				case "int":
					if (
						!Number.isInteger(spec.min) ||
						!Number.isInteger(spec.max) ||
						(spec.min as number) > (spec.max as number)
					)
						where("int needs finite integer bounds with min <= max");
					break;
				case "bool":
					break;
				case "text":
					if (def.kind !== "survey" || def.origin !== "client")
						where("text is allowed only on a client survey event");
					if (
						!Number.isInteger(spec.max) ||
						(spec.max as number) < 1 ||
						(spec.max as number) > MAX_TEXT
					)
						where(`text needs a max of 1 to ${MAX_TEXT}`);
					break;
				default:
					where(
						`unknown property kind ${JSON.stringify((spec as { kind?: unknown }).kind)}`,
					);
			}
		}
	}
	return problems;
}

function isValidValue(spec: PropSpec, value: unknown): boolean {
	switch (spec.kind) {
		case "enum":
			return typeof value === "string" && spec.values.includes(value);
		case "int":
			return (
				typeof value === "number" &&
				Number.isInteger(value) &&
				value >= spec.min &&
				value <= spec.max
			);
		case "bool":
			return typeof value === "boolean";
		case "text":
			return typeof value === "string" && Array.from(value).length <= spec.max;
	}
}

export type CheckResult =
	| {
			ok: true;
			schemaVersion: number;
			properties: Record<string, string | number | boolean>;
	  }
	| {
			ok: false;
			reason:
				| "unknown_event"
				| "bad_properties"
				| "unknown_property"
				| "bad_property_value"
				| "missing_property";
	  };

/** Checks one event against a registry. Both the app and the Worker use this. */
export function checkEvent(
	registry: EventRegistry,
	name: string,
	props: unknown,
): CheckResult {
	if (!Object.hasOwn(registry, name))
		return { ok: false, reason: "unknown_event" };
	const def = registry[name];
	const given = props ?? {};
	if (!isRecord(given)) return { ok: false, reason: "bad_properties" };

	const properties: Record<string, string | number | boolean> = {};
	for (const [key, value] of Object.entries(given)) {
		if (!Object.hasOwn(def.props, key))
			return { ok: false, reason: "unknown_property" };
		if (!isValidValue(def.props[key], value))
			return { ok: false, reason: "bad_property_value" };
		properties[key] = value as string | number | boolean;
	}
	for (const [key, spec] of Object.entries(def.props)) {
		if (!spec.optional && !Object.hasOwn(properties, key))
			return { ok: false, reason: "missing_property" };
	}
	return { ok: true, schemaVersion: def.schemaVersion, properties };
}

function byOrigin(
	registry: EventRegistry,
	origin: EventDef["origin"],
): EventRegistry {
	return Object.fromEntries(
		Object.entries(registry).filter(([, def]) => def.origin === origin),
	);
}

/** The events a client may send. The Worker's `/api/e` allowlist is exactly this. */
export function clientEvents(registry: EventRegistry): EventRegistry {
	return byOrigin(registry, "client");
}

/** The events only the Worker may send. */
export function serverEvents(registry: EventRegistry): EventRegistry {
	return byOrigin(registry, "server");
}

/** Maps a location to a route pattern. Query, hash and unknown paths never get through. */
export function pageviewFor(location: string): {
	event: "$pageview";
	properties: { route: Route };
} {
	let path = location.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
	path = path.split(/[?#]/, 1)[0];
	if (!path.startsWith("/")) path = `/${path}`;
	if (path.length > 1) path = path.replace(/\/+$/, "");
	return { event: "$pageview", properties: { route: routeFor(path) } };
}

function routeFor(path: string): Route {
	const known = ROUTES.filter((route) => route !== "other");
	const exact = known.find((route) => route === path);
	if (exact) return exact;
	const segments = path.split("/");
	const dynamic = known.find((route) => {
		const parts = route.split("/");
		return (
			parts.length === segments.length &&
			parts.every(
				(part, i) =>
					(part.startsWith("[") && segments[i] !== "") || part === segments[i],
			)
		);
	});
	return dynamic ?? "other";
}
