/**
 * The micro-surveys and the feedback form as PostHog "API surveys": what each one asks, the
 * choices it offers, and how an answer is written down for PostHog. The app's wording is
 * checked against this (`app/test/surveys.test.ts`), because PostHog counts a response only
 * when it matches a choice of the survey set up there.
 *
 * The survey and question ids are placeholders. The real ones come from the surveys the
 * owner creates in PostHog (type API, same questions and choices); they are not secrets.
 */

/** The micro-surveys, by registry event name, in the order they are asked. */
export const MICRO_SURVEYS = [
	"survey_found",
	"survey_reading",
	"survey_disappointment",
	"survey_voice_rating",
	"survey_next",
] as const;

export type MicroSurvey = (typeof MICRO_SURVEYS)[number];

export const FEEDBACK_EVENT = "feedback_sent";

/** The longest feedback message, in characters. */
export const FEEDBACK_MESSAGE_MAX = 2000;
export const APP_VERSION_MAX = 32;

export const FOUND_CHOICES = {
	google: "Google",
	ai: "ChatGPT or another AI",
	reddit: "Reddit",
	school: "School or teacher",
	friend: "Friend",
	other: "Other",
} as const;

export const READING_CHOICES = {
	study: "Study",
	work: "Work",
	leisure: "Leisure",
	training: "Training to read faster",
} as const;

export const DISAPPOINTMENT_CHOICES = {
	very: "Very disappointed",
	somewhat: "Somewhat disappointed",
	not: "Not disappointed",
} as const;

export const VOICE_RATING_CHOICES = {
	good: "Good",
	ok: "OK",
	bad: "Bad",
} as const;

export const NEXT_CHOICES = {
	ai: "AI summaries and quizzes",
	languages: "More languages",
	voices: "More voices",
	other: "Something else",
	nothing: "Nothing",
} as const;

export const FEEDBACK_TOPIC_CHOICES = {
	bug: "A bug",
	idea: "An idea",
	praise: "Praise",
	other: "Something else",
} as const;

export const FEEDBACK_AREA_CHOICES = {
	reading: "Reading",
	files: "Opening files",
	listen: "Listen",
	library: "Library and stats",
	other: "Something else",
} as const;

export type FeedbackTopic = keyof typeof FEEDBACK_TOPIC_CHOICES;
export type FeedbackArea = keyof typeof FEEDBACK_AREA_CHOICES;

/** The enum values of a choice list, in its order. */
export function choiceValues<T extends Readonly<Record<string, string>>>(
	choices: T,
): (keyof T & string)[] {
	return Object.keys(choices) as (keyof T & string)[];
}

export interface SurveyQuestion {
	/** The event property that holds the answer. */
	prop: string;
	questionId: string;
	question: string;
	/** Left out for free text. */
	choices?: Readonly<Record<string, string>>;
}

export interface SurveyDefinition {
	surveyId: string;
	questions: readonly [SurveyQuestion, ...SurveyQuestion[]];
}

const placeholder = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A micro-survey: one question, answered by one enum. */
function single(
	n: number,
	question: string,
	choices: Readonly<Record<string, string>>,
): SurveyDefinition {
	return {
		surveyId: placeholder(n),
		questions: [
			{ prop: "answer", questionId: placeholder(100 + n), question, choices },
		],
	};
}

export const SURVEY_DEFINITIONS: Readonly<
	Record<MicroSurvey | typeof FEEDBACK_EVENT, SurveyDefinition>
> = {
	survey_found: single(1, "How did you find Speeedy?", FOUND_CHOICES),
	survey_reading: single(2, "What are you mainly reading?", READING_CHOICES),
	survey_disappointment: single(
		3,
		"How would you feel if Speeedy disappeared?",
		DISAPPOINTMENT_CHOICES,
	),
	survey_voice_rating: single(
		4,
		"How does the on-device voice sound?",
		VOICE_RATING_CHOICES,
	),
	survey_next: single(5, "What should Speeedy add next?", NEXT_CHOICES),
	feedback_sent: {
		surveyId: placeholder(6),
		questions: [
			{
				prop: "topic",
				questionId: placeholder(106),
				question: "What is it about?",
				choices: FEEDBACK_TOPIC_CHOICES,
			},
			{
				prop: "area",
				questionId: placeholder(107),
				question: "Which part of Speeedy?",
				choices: FEEDBACK_AREA_CHOICES,
			},
			{
				prop: "message",
				questionId: placeholder(108),
				question: "Your message",
			},
		],
	},
};

/**
 * A checked survey event as PostHog's documented `survey sent` event
 * (https://posthog.com/docs/surveys/implementing-custom-surveys): the survey id, one
 * `$survey_response_<question id>` per question, the questions, and a submission id. Every
 * property that is not an answer (route, surface, `exp_` variants) stays beside them. No
 * `$set` is sent: Speeedy keeps no person profile. Undefined for an event that is not a
 * survey defined here.
 */
export function toPostHogSurvey(
	event: string,
	properties: Readonly<Record<string, unknown>>,
	submissionId: string,
): { event: "survey sent"; properties: Record<string, unknown> } | undefined {
	if (!Object.hasOwn(SURVEY_DEFINITIONS, event)) return undefined;
	const { surveyId, questions } =
		SURVEY_DEFINITIONS[event as keyof typeof SURVEY_DEFINITIONS];

	const rest = { ...properties };
	const responses: Record<string, unknown> = {};
	for (const { prop, questionId, choices } of questions) {
		const value = rest[prop];
		delete rest[prop];
		if (typeof value !== "string") continue;
		responses[`$survey_response_${questionId}`] = choices
			? choices[value]
			: value;
	}
	return {
		event: "survey sent",
		properties: {
			...rest,
			...responses,
			$survey_id: surveyId,
			$survey_submission_id: submissionId,
			$survey_completed: true,
			$survey_questions: questions.map(({ questionId, question }) => ({
				id: questionId,
				question,
			})),
		},
	};
}
