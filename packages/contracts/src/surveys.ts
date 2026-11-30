export const FEEDBACK_EVENT = "feedback_sent";
export const FEEDBACK_MESSAGE_MAX = 2000;
export const MICRO_SURVEYS = [] as const;

export interface SurveyQuestion {
	prop: string;
	questionId: string;
	question: string;
	choices?: Readonly<Record<string, string>>;
}

export interface SurveyDefinition {
	surveyId: string;
	questions: readonly [SurveyQuestion, ...SurveyQuestion[]];
}

export const SURVEY_DEFINITIONS: Readonly<Record<string, SurveyDefinition>> =
	{};

export function toPostHogSurvey(
	_event: string,
	_properties: Readonly<Record<string, unknown>>,
	_submissionId: string,
): { event: string; properties: Record<string, unknown> } | undefined {
	return undefined;
}
