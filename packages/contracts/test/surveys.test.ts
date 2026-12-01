import { describe, expect, it } from "vitest";
import {
	checkEvent,
	clientEvents,
	createAnalytics,
	EVENTS,
	FEEDBACK_EVENT,
	FEEDBACK_MESSAGE_MAX,
	MICRO_SURVEYS,
	SURVEY_DEFINITIONS,
	toPostHogSurvey,
} from "../src/index.ts";

const allowed = clientEvents(EVENTS);

const feedback = {
	topic: "bug",
	area: "reading",
	message: "The words stop after the first page.",
	app_version: "2.0.0",
	route: "/reader",
	surface: "web",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("the micro-surveys in the registry", () => {
	it("lists the five in the order they are asked", () => {
		expect(MICRO_SURVEYS).toEqual([
			"survey_found",
			"survey_reading",
			"survey_disappointment",
			"survey_voice_rating",
			"survey_next",
		]);
	});

	it("declares each as a client survey event with one enum answer and no text", () => {
		for (const name of MICRO_SURVEYS) {
			const def = EVENTS[name];
			expect(def.origin, name).toBe("client");
			expect(def.kind, name).toBe("survey");
			const own = Object.entries(def.props).filter(
				([prop]) => !prop.startsWith("exp_"),
			);
			expect(
				own.map(([prop, spec]) => [prop, spec.kind]),
				name,
			).toEqual([["answer", "enum"]]);
		}
	});

	it("offers the answers of the spec", () => {
		const labels = (name: (typeof MICRO_SURVEYS)[number]) =>
			Object.values(SURVEY_DEFINITIONS[name].questions[0].choices ?? {});
		expect(labels("survey_found")).toEqual([
			"Google",
			"ChatGPT or another AI",
			"Reddit",
			"School or teacher",
			"Friend",
			"Other",
		]);
		expect(labels("survey_reading")).toEqual([
			"Study",
			"Work",
			"Leisure",
			"Training to read faster",
		]);
		expect(labels("survey_disappointment")).toEqual([
			"Very disappointed",
			"Somewhat disappointed",
			"Not disappointed",
		]);
		expect(labels("survey_voice_rating")).toEqual(["Good", "OK", "Bad"]);
		expect(labels("survey_next")).toEqual([
			"AI summaries and quizzes",
			"More languages",
			"More voices",
			"Something else",
			"Nothing",
		]);
	});

	it("takes only the declared answers", () => {
		expect(checkEvent(allowed, "survey_found", { answer: "reddit" }).ok).toBe(
			true,
		);
		expect(
			checkEvent(allowed, "survey_found", { answer: "my private text" }).ok,
		).toBe(false);
	});

	it("keeps every enum value and its choice label in step", () => {
		for (const name of [...MICRO_SURVEYS, FEEDBACK_EVENT] as const) {
			for (const question of SURVEY_DEFINITIONS[name].questions) {
				if (!question.choices) continue;
				const spec = EVENTS[name].props[
					question.prop as keyof (typeof EVENTS)[typeof name]["props"]
				] as unknown as { values: string[] };
				expect(spec.values, `${name}.${question.prop}`).toEqual(
					Object.keys(question.choices),
				);
			}
		}
	});
});

describe("the feedback event", () => {
	it("carries two enums, bounded text, the app version, route and surface, and no email", () => {
		const def = EVENTS[FEEDBACK_EVENT];
		expect(def.kind).toBe("survey");
		expect(
			Object.keys(def.props).filter((prop) => !prop.startsWith("exp_")),
		).toEqual(["topic", "area", "message", "app_version", "route", "surface"]);
		expect(def.props.message).toMatchObject({
			kind: "text",
			max: FEEDBACK_MESSAGE_MAX,
		});
		expect(checkEvent(allowed, FEEDBACK_EVENT, feedback).ok).toBe(true);
		expect(
			checkEvent(allowed, FEEDBACK_EVENT, {
				...feedback,
				email: "a@b.example",
			}),
		).toEqual({ ok: false, reason: "unknown_property" });
	});
});

describe("toPostHogSurvey: PostHog's documented `survey sent` event", () => {
	// https://posthog.com/docs/surveys/implementing-custom-surveys: `$survey_id`, one
	// `$survey_response_<question_id>` per question, `$survey_submission_id`,
	// `$survey_completed` and `$survey_questions` as `[{ id, question }]`.
	it("turns an enum answer into the choice's label under the question's response key", () => {
		const { surveyId, questions } = SURVEY_DEFINITIONS.survey_found;
		const sent = toPostHogSurvey(
			"survey_found",
			{ answer: "ai", exp_pipeline_check: "off" },
			"11111111-2222-4333-8444-555555555555",
		);
		expect(sent).toEqual({
			event: "survey sent",
			properties: {
				$survey_id: surveyId,
				$survey_submission_id: "11111111-2222-4333-8444-555555555555",
				$survey_completed: true,
				$survey_questions: [
					{
						id: questions[0].questionId,
						question: "How did you find Speeedy?",
					},
				],
				[`$survey_response_${questions[0].questionId}`]:
					"ChatGPT or another AI",
				exp_pipeline_check: "off",
			},
		});
	});

	it("answers each feedback question and keeps version, route and surface beside them", () => {
		const [topic, area, message] = SURVEY_DEFINITIONS[FEEDBACK_EVENT].questions;
		const sent = toPostHogSurvey(FEEDBACK_EVENT, feedback, "s-1");
		expect(sent?.event).toBe("survey sent");
		expect(sent?.properties).toMatchObject({
			[`$survey_response_${topic?.questionId}`]: "A bug",
			[`$survey_response_${area?.questionId}`]: "Reading",
			[`$survey_response_${message?.questionId}`]: feedback.message,
			app_version: "2.0.0",
			route: "/reader",
			surface: "web",
		});
		for (const raw of ["topic", "area", "message"]) {
			expect(sent?.properties).not.toHaveProperty(raw);
		}
	});

	it("knows nothing about events that are not surveys", () => {
		expect(toPostHogSurvey("$pageview", { route: "/" }, "s-1")).toBeUndefined();
	});

	it("gives every survey and question its own id", () => {
		const all = Object.values(SURVEY_DEFINITIONS);
		const surveys = all.map((survey) => survey.surveyId);
		const questions = all.flatMap((survey) =>
			survey.questions.map((question) => question.questionId),
		);
		expect(new Set(surveys).size).toBe(6);
		expect(new Set(questions).size).toBe(questions.length);
		for (const id of [...surveys, ...questions]) {
			// Placeholders until the owner creates the surveys, in the shape PostHog uses.
			expect(id).toMatch(UUID);
		}
	});
});

describe("sending feedback", () => {
	function harness(status = 202) {
		const requests: { url: string; init: RequestInit }[] = [];
		const analytics = createAnalytics({
			randomUUID: () => "visit-0000-0000",
			schedule: () => undefined,
			experiments: () => ({ exp_pipeline_check: "off" }),
			fetch: (async (url: string, init: RequestInit) => {
				requests.push({ url, init });
				return new Response(null, { status });
			}) as unknown as typeof fetch,
		});
		return { analytics, requests };
	}

	it("posts at once, alone, with the honeypot beside the events and no credentials", async () => {
		const { analytics, requests } = harness();
		analytics.track("$pageview", { route: "/reader" });
		await expect(analytics.sendFeedback(feedback as never, "")).resolves.toBe(
			"sent",
		);
		expect(requests).toHaveLength(1);
		expect(requests[0]?.url).toBe("/api/e");
		expect(requests[0]?.init).toMatchObject({
			method: "POST",
			credentials: "omit",
			referrerPolicy: "no-referrer",
		});
		expect(JSON.parse(String(requests[0]?.init.body))).toEqual({
			visit: "visit-0000-0000",
			website: "",
			events: [
				{
					event: FEEDBACK_EVENT,
					properties: { ...feedback, exp_pipeline_check: "off" },
				},
			],
		});
	});

	it("says when it was refused for coming too often, or did not arrive", async () => {
		await expect(
			harness(429).analytics.sendFeedback(feedback as never, ""),
		).resolves.toBe("rate_limited");
		await expect(
			harness(502).analytics.sendFeedback(feedback as never, ""),
		).resolves.toBe("failed");
	});

	it("sends nothing that does not fit the registry", async () => {
		const { analytics, requests } = harness();
		await expect(
			analytics.sendFeedback(
				{ ...feedback, message: "x".repeat(FEEDBACK_MESSAGE_MAX + 1) } as never,
				"",
			),
		).resolves.toBe("failed");
		expect(requests).toHaveLength(0);
	});

	it("is the only way feedback leaves: `track` refuses it", () => {
		const { analytics } = harness();
		expect(analytics.track(FEEDBACK_EVENT, feedback as never)).toBe(false);
	});
});
