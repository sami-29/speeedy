import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SURVEY_DEFINITIONS } from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src";
import { network } from "./network";

const VISIT = "7b1f0c9e-4c1d-4a53-9a43-0d6c7f1d2e11";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Sent {
	event: string;
	properties: Record<string, unknown>;
}

let batches: Sent[][];

beforeEach(() => {
	batches = [];
	network.use(
		http.post("https://posthog.test/batch/", async ({ request }) => {
			const body = (await request.json()) as { batch: Sent[] };
			batches.push(body.batch);
			return HttpResponse.json({ status: 1 });
		}),
	);
});

// Each test uses its own address, so one test's rate limit never reaches another.
let nextIp = 0;
const freshIp = () => `203.0.113.${++nextIp}`;

async function post(body: unknown, ip = freshIp()): Promise<Response> {
	const ctx = createExecutionContext();
	const request = new Request("https://speeedy.app/api/e", {
		method: "POST",
		headers: { "content-type": "application/json", "cf-connecting-ip": ip },
		body: JSON.stringify(body),
	}) as Request<unknown, IncomingRequestCfProperties>;
	const response = await worker.fetch(request, env, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

const feedback = {
	event: "feedback_sent",
	properties: {
		topic: "idea",
		area: "listen",
		message: "A slower voice would help.",
		app_version: "2.0.0",
		route: "/library",
		surface: "pwa",
	},
};

const withTrap = (website: unknown = "", events: unknown[] = [feedback]) => ({
	visit: VISIT,
	website,
	events,
});

describe("a micro-survey answer through /api/e", () => {
	it("reaches PostHog as a `survey sent` event with the choice's label", async () => {
		const response = await post({
			visit: VISIT,
			events: [
				{ event: "survey_disappointment", properties: { answer: "very" } },
			],
		});
		expect(response.status).toBe(202);

		const { surveyId, questions } = SURVEY_DEFINITIONS.survey_disappointment;
		const [sent] = batches[0] ?? [];
		expect(sent?.event).toBe("survey sent");
		expect(sent?.properties).toMatchObject({
			$survey_id: surveyId,
			$survey_completed: true,
			[`$survey_response_${questions[0].questionId}`]: "Very disappointed",
			distinct_id: VISIT,
			$process_person_profile: false,
		});
		expect(sent?.properties.$survey_submission_id).toMatch(UUID);
		expect(sent?.properties).not.toHaveProperty("answer");
		expect(sent?.properties).not.toHaveProperty("$ip");
		expect(sent?.properties).not.toHaveProperty("$set");
	});

	it("gives each answer its own submission id", async () => {
		const answer = {
			event: "survey_reading",
			properties: { answer: "work" },
		};
		await post({ visit: VISIT, events: [answer, answer] });
		const ids = (batches[0] ?? []).map(
			(e) => e.properties.$survey_submission_id,
		);
		expect(new Set(ids).size).toBe(2);
	});

	it("refuses an answer off the list and forwards nothing", async () => {
		const response = await post({
			visit: VISIT,
			events: [
				{ event: "survey_next", properties: { answer: "a free string" } },
			],
		});
		expect(response.status).toBe(400);
		expect(batches).toHaveLength(0);
	});
});

describe("feedback through /api/e", () => {
	it("is forwarded as a survey response, with no honeypot field, no IP and no cookie", async () => {
		const ip = freshIp();
		const response = await post(withTrap(), ip);
		expect(response.status).toBe(202);
		expect(response.headers.get("set-cookie")).toBeNull();

		const [topic, area, message] = SURVEY_DEFINITIONS.feedback_sent.questions;
		const [sent] = batches[0] ?? [];
		expect(sent?.event).toBe("survey sent");
		expect(sent?.properties).toMatchObject({
			[`$survey_response_${topic?.questionId}`]: "An idea",
			[`$survey_response_${area?.questionId}`]: "Listen",
			[`$survey_response_${message?.questionId}`]: "A slower voice would help.",
			app_version: "2.0.0",
			route: "/library",
			surface: "pwa",
		});
		const forwarded = JSON.stringify(batches);
		expect(forwarded).not.toContain(ip);
		expect(forwarded).not.toContain("website");
	});

	it("answers 502 when PostHog refuses it, so the form keeps the text", async () => {
		network.use(
			http.post("https://posthog.test/batch/", () =>
				HttpResponse.json({ status: 0 }, { status: 500 }),
			),
		);
		const response = await post(withTrap());
		expect(response.status).toBe(502);
		expect(await response.json()).toEqual({ error: "forward_failed" });
	});

	it("answers 502 when PostHog cannot be reached", async () => {
		network.use(
			http.post("https://posthog.test/batch/", () => HttpResponse.error()),
		);
		expect((await post(withTrap())).status).toBe(502);
	});

	it("takes a message from /classic, the 1.x app, with its route", async () => {
		const response = await post(
			withTrap("", [
				{
					...feedback,
					properties: {
						...feedback.properties,
						area: "other",
						app_version: "classic",
						route: "/classic",
						surface: "web",
					},
				},
			]),
			freshIp(),
		);
		expect(response.status).toBe(202);
		expect(batches[0]?.[0]?.properties).toMatchObject({
			app_version: "classic",
			route: "/classic",
		});
	});

	it("drops a submission that filled the honeypot, and answers as it would a reader", async () => {
		const real = await post(withTrap());
		const trapped = await post(withTrap("https://spam.example"));
		expect(trapped.status).toBe(real.status);
		expect(await trapped.json()).toEqual(await real.json());
		expect(batches).toHaveLength(1);
		expect(JSON.stringify(batches)).not.toContain("spam.example");
	});

	it("refuses feedback with no honeypot field at all", async () => {
		const response = await post({ visit: VISIT, events: [feedback] });
		expect(response.status).toBe(400);
		expect(batches).toHaveLength(0);
	});

	it("takes one feedback per request, so each one is counted", async () => {
		expect((await post(withTrap("", [feedback, feedback]))).status).toBe(400);
		const mixed = [
			{ event: "$pageview", properties: { route: "/" } },
			feedback,
		];
		expect((await post(withTrap("", mixed))).status).toBe(400);
		expect(batches).toHaveLength(0);
	});

	it("limits feedback per IP address, honeypot hits included", async () => {
		const ip = freshIp();
		const statuses: number[] = [];
		for (let i = 0; i < 4; i++) {
			statuses.push((await post(withTrap(i === 0 ? "bot" : ""), ip)).status);
		}
		expect(statuses).toEqual([202, 202, 202, 429]);
		expect(batches).toHaveLength(2);
		// Another address is not held back, and neither are this one's usage events.
		expect((await post(withTrap())).status).toBe(202);
		const view = {
			visit: VISIT,
			events: [{ event: "$pageview", properties: { route: "/" } }],
		};
		expect((await post(view, ip)).status).toBe(202);
	});
});
