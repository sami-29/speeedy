import {
	type FeedbackArea,
	type FeedbackTopic,
	type MicroSurvey,
	SURVEY_DEFINITIONS,
} from "@speeedy/contracts";
import { m } from "#lib/paraglide/messages.js";

type Choice = { value: string; label: () => string };

/** The question and the choices of each micro-survey, in the reader's language. */
export const SURVEY_COPY: Record<
	MicroSurvey,
	{ question: () => string; choices: Choice[] }
> = {
	survey_found: {
		question: m.survey_found_question,
		choices: choices("survey_found", {
			google: m.survey_found_google,
			ai: m.survey_found_ai,
			reddit: m.survey_found_reddit,
			school: m.survey_found_school,
			friend: m.survey_found_friend,
			other: m.survey_found_other,
		}),
	},
	survey_reading: {
		question: m.survey_reading_question,
		choices: choices("survey_reading", {
			study: m.survey_reading_study,
			work: m.survey_reading_work,
			leisure: m.survey_reading_leisure,
			training: m.survey_reading_training,
		}),
	},
	survey_disappointment: {
		question: m.survey_disappointment_question,
		choices: choices("survey_disappointment", {
			very: m.survey_disappointment_very,
			somewhat: m.survey_disappointment_somewhat,
			not: m.survey_disappointment_not,
		}),
	},
	survey_voice_rating: {
		question: m.survey_voice_rating_question,
		choices: choices("survey_voice_rating", {
			good: m.survey_voice_rating_good,
			ok: m.survey_voice_rating_ok,
			bad: m.survey_voice_rating_bad,
		}),
	},
	survey_next: {
		question: m.survey_next_question,
		choices: choices("survey_next", {
			ai: m.survey_next_ai,
			languages: m.survey_next_languages,
			voices: m.survey_next_voices,
			other: m.survey_next_other,
			nothing: m.survey_next_nothing,
		}),
	},
};

export const TOPIC_COPY: Record<FeedbackTopic, () => string> = {
	bug: m.feedback_topic_bug,
	idea: m.feedback_topic_idea,
	praise: m.feedback_topic_praise,
	other: m.feedback_topic_other,
};

export const AREA_COPY: Record<FeedbackArea, () => string> = {
	reading: m.feedback_area_reading,
	files: m.feedback_area_files,
	listen: m.feedback_area_listen,
	library: m.feedback_area_library,
	other: m.feedback_area_other,
};

/** The choices in the registry's order, each with its wording. */
function choices(
	survey: MicroSurvey,
	labels: Record<string, () => string>,
): Choice[] {
	const [{ choices: declared = {} }] = SURVEY_DEFINITIONS[survey].questions;
	return Object.keys(declared).map((value) => ({
		value,
		label: labels[value] as () => string,
	}));
}
