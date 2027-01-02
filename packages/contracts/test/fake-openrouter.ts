// A stand-in for OpenRouter on 127.0.0.1, for the model test's tests (ticket 115). No test
// reaches the real service: every request lands here, and is recorded.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { AiRequest } from "../src/index.ts";

export type FakeEndpoint = {
	tag: string;
	provider_name: string;
	pricing: { prompt: string; completion: string };
	supported_parameters: string[];
};

export type FakeReply =
	| { content: string; usage?: Record<string, number> }
	| { status: number; body?: unknown };

export type FakeOptions = {
	/** The models the fake knows: each has an EU endpoint that stores nothing. */
	models?: string[];
	/** The endpoints the EU address lists for each model. */
	euEndpoints?: (model: string) => FakeEndpoint[];
	/** The endpoints that store nothing, as `GET /endpoints/zdr` lists them. */
	zdrEndpoints?: () => unknown[];
	/** The answer to one chat request. */
	reply?: (body: AiRequest) => FakeReply;
};

export type Recorded = {
	method: string;
	path: string;
	authorization: string | undefined;
	body: unknown;
};

/** Endpoints in the EU that store nothing and give fixed-shape answers. */
export const euEndpoint = (tag = "vertex/europe"): FakeEndpoint => ({
	tag,
	provider_name: "Fake Cloud",
	pricing: { prompt: "0.0000001", completion: "0.0000005" },
	supported_parameters: [
		"response_format",
		"structured_outputs",
		"max_tokens",
		"reasoning",
	],
});

export const zdrFor = (models: string[], tag = "vertex/europe") =>
	models.map((model) => ({
		name: `Fake Cloud | ${model}`,
		model_id: model,
		tag,
	}));

const sentencesOf = (text: string) =>
	text
		.split(/(?<=[.!?])\s+/)
		.map((part) => part.trim())
		.filter((part) => part.split(/\s+/).length >= 4 && part.length <= 400);

/** Seven good questions about a passage: each proves its answer with one of its sentences. */
export function goodQuiz(passage: string) {
	const questions = sentencesOf(passage)
		.slice(0, 7)
		.map((evidence, n) => ({
			question: `What does sentence number ${n + 1} say?`,
			options: [
				`Alpha ${n + 1}`,
				`Beta ${n + 1}`,
				`Gamma ${n + 1}`,
				`Delta ${n + 1}`,
			],
			answer: 0,
			evidence,
		}));
	return JSON.stringify({ questions });
}

/**
 * Seven good questions about any of the 50 passages, taking clauses as well as sentences, so
 * that every passage gives a quiz of five. Each proves its answer with a clause of the passage.
 */
export function fullQuiz(passage: string) {
	const clauses = passage
		.split(/(?<=[.!?,;:])\s+/)
		.map((part) => part.trim())
		.filter((part) => part.split(/\s+/).length >= 4 && part.length <= 400);
	const questions = [...new Set(clauses)].slice(0, 7).map((evidence, n) => ({
		question: `What does clause number ${n + 1} say?`,
		options: [
			`Alpha ${n + 1}`,
			`Beta ${n + 1}`,
			`Gamma ${n + 1}`,
			`Delta ${n + 1}`,
		],
		answer: 0,
		evidence,
	}));
	return JSON.stringify({ questions });
}

/** The judge's verdicts on every question it is sent. */
export function judgeAll(body: AiRequest, answerable = true, oneAnswer = true) {
	const sent = JSON.parse(body.messages[1]?.content ?? "{}") as {
		questions: unknown[];
	};
	return JSON.stringify({
		verdicts: sent.questions.map((_, n) => ({
			number: n + 1,
			answerable,
			one_answer: oneAnswer,
		})),
	});
}

/**
 * A reply function whose judge finds the first question of its first `count` requests not
 * to have one answer, and whose models write good quizzes. For testing the pass bar.
 */
export function judgeFailingFirst(count: number, judge: string) {
	let calls = 0;
	return (body: AiRequest): FakeReply => {
		if (body.model !== judge)
			return { content: fullQuiz(body.messages[1]?.content ?? ""), usage };
		const failing = calls++ < count;
		const verdicts = (
			JSON.parse(judgeAll(body)) as { verdicts: Record<string, unknown>[] }
		).verdicts.map((verdict, n) => ({
			...verdict,
			one_answer: !(failing && n === 0),
		}));
		return { content: JSON.stringify({ verdicts }), usage };
	};
}

const usage = { prompt_tokens: 1000, completion_tokens: 500, cost: 0.0004 };

/** Quiz requests get good quizzes and judge requests pass everything. */
export function goodReply(body: AiRequest): FakeReply {
	if (body.response_format.json_schema.name === "quiz")
		return { content: goodQuiz(body.messages[1]?.content ?? ""), usage };
	return { content: judgeAll(body), usage };
}

async function readBody(request: IncomingMessage) {
	let text = "";
	for await (const chunk of request) text += chunk;
	return text ? (JSON.parse(text) as unknown) : undefined;
}

export async function startFakeOpenRouter(options: FakeOptions = {}) {
	const recorded: Recorded[] = [];
	const euEndpoints = options.euEndpoints ?? (() => [euEndpoint()]);
	const zdrEndpoints =
		options.zdrEndpoints ?? (() => zdrFor(options.models ?? []));
	const reply = options.reply ?? goodReply;
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://fake");
		const body = await readBody(request);
		recorded.push({
			method: request.method ?? "",
			path: url.pathname,
			authorization: request.headers.authorization,
			body,
		});
		const send = (status: number, value: unknown) => {
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify(value));
		};
		const endpoints = url.pathname.match(
			/^\/api\/v1\/models\/(.+)\/endpoints$/,
		);
		if (request.method === "GET" && endpoints?.[1]) {
			const model = decodeURIComponent(endpoints[1]);
			return send(200, { data: { id: model, endpoints: euEndpoints(model) } });
		}
		if (request.method === "GET" && url.pathname === "/api/v1/endpoints/zdr")
			return send(200, { data: zdrEndpoints() });
		if (
			request.method === "POST" &&
			url.pathname === "/api/v1/chat/completions"
		) {
			const answer = reply(body as AiRequest);
			if ("status" in answer)
				return send(answer.status, answer.body ?? { error: "fake" });
			return send(200, {
				id: "gen-fake",
				choices: [{ message: { role: "assistant", content: answer.content } }],
				usage: answer.usage,
			});
		}
		send(404, { error: "not found" });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${port}/api/v1`,
		recorded,
		chats: () =>
			recorded.filter((each) => each.path.endsWith("/chat/completions")),
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}
