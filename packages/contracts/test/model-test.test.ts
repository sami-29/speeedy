// The model test (ticket 115): a command the owner runs by hand that puts each model through
// 50 passages and says which ones write good enough quizzes. These tests run it against a
// fake OpenRouter on this machine; nothing here reaches the real one.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadPassages, main } from "../scripts/model-test/run.ts";
import {
	type AiRequest,
	NO_STORAGE_PROVIDER,
	quizRequest,
} from "../src/index.ts";
import {
	euEndpoint,
	type FakeOptions,
	type FakeReply,
	goodQuiz,
	goodReply,
	judgeAll,
	judgeFailingFirst,
	startFakeOpenRouter,
	zdrFor,
} from "./fake-openrouter.ts";

const QUICK = "fake/quick";
const BROKEN = "fake/broken";
const JUDGE = "fake/judge";
const KEY = "sk-or-fake-key";
const passages = await loadPassages();

let fake: Awaited<ReturnType<typeof startFakeOpenRouter>>;
let out: string;
/** What the command printed and which chat requests it sent, in order. */
let events: string[];

beforeEach(async () => {
	out = await mkdtemp(join(tmpdir(), "model-test-"));
	events = [];
});

afterEach(async () => {
	await fake?.close();
	await rm(out, { recursive: true, force: true });
});

const start = async (options: FakeOptions = {}) => {
	fake = await startFakeOpenRouter({
		models: [QUICK, BROKEN, JUDGE],
		...options,
	});
};

/** Every request must go to the fake: anything else fails the test. */
const onlyFake: typeof fetch = (input, init) => {
	const url = input instanceof Request ? input.url : String(input);
	if (!url.startsWith(fake.baseUrl))
		throw new Error(`The command left the fake: ${url}`);
	if (url.endsWith("/chat/completions")) events.push("chat");
	return fetch(input, init);
};

const run = (
	args: string[],
	env: Record<string, string | undefined> = { OPENROUTER_API_KEY: KEY },
) =>
	main(args, env, {
		fetch: onlyFake,
		log: (line) => events.push(line),
	});

const runTest = (
	extra: string[] = [],
	env?: Record<string, string | undefined>,
) =>
	run(
		[
			"run",
			"--base-url",
			fake.baseUrl,
			"--out",
			out,
			"--models",
			QUICK,
			"--judge",
			JUDGE,
			"--passages",
			"3",
			...extra,
		],
		env,
	);

const printed = () => events.filter((each) => each !== "chat").join("\n");
const chatBodies = () => fake.chats().map((each) => each.body as AiRequest);

describe("the model test refuses to start", () => {
	it("without a key, and sends nothing", async () => {
		await start();
		expect(await runTest([], {})).not.toBe(0);
		expect(printed()).toMatch(/OPENROUTER_API_KEY/);
		expect(await runTest([], { OPENROUTER_API_KEY: "  " })).not.toBe(0);
		expect(fake.recorded).toEqual([]);
	});

	it("in CI, and sends nothing", async () => {
		await start();
		expect(await runTest([], { OPENROUTER_API_KEY: KEY, CI: "true" })).not.toBe(
			0,
		);
		expect(printed()).toMatch(/CI/);
		expect(fake.recorded).toEqual([]);
	});

	it("for a kind of test it doesn't know", async () => {
		await start();
		expect(await runTest(["--kind", "poems"])).not.toBe(0);
		expect(printed()).toMatch(/quiz/);
		expect(fake.recorded).toEqual([]);
	});

	it("when a model has no EU provider that stores nothing and gives fixed-shape answers", async () => {
		const cases: FakeOptions[] = [
			// No fixed-shape answers in the EU: JSON mode alone doesn't enforce the shape.
			{
				euEndpoints: (model) =>
					model === BROKEN
						? [
								{
									...euEndpoint(),
									supported_parameters: ["max_tokens", "response_format"],
								},
							]
						: [euEndpoint()],
			},
			// Not in the EU at all.
			{ euEndpoints: (model) => (model === BROKEN ? [] : [euEndpoint()]) },
			// In the EU, but that provider may store text.
			{ zdrEndpoints: () => zdrFor([QUICK, JUDGE]) },
			// Stores nothing, but only outside the EU.
			{
				zdrEndpoints: () => [
					...zdrFor([QUICK, JUDGE]),
					...zdrFor([BROKEN], "vertex/us"),
				],
			},
		];
		for (const options of cases) {
			await fake?.close();
			events = [];
			await start(options);
			expect(await runTest(["--models", `${QUICK},${BROKEN}`])).not.toBe(0);
			expect(printed()).toMatch(new RegExp(`${BROKEN}.*EU`));
			expect(fake.chats()).toEqual([]);
		}
	});

	it("when the judge has no such provider either", async () => {
		await start({ zdrEndpoints: () => zdrFor([QUICK]) });
		expect(await runTest()).not.toBe(0);
		expect(printed()).toMatch(new RegExp(JUDGE));
		expect(fake.chats()).toEqual([]);
	});
});

/** The passages a run of this many takes: evenly over the list. */
const spread = (count: number) =>
	Array.from(
		{ length: count },
		(_, n) =>
			passages[
				Math.floor((n * passages.length) / count)
			] as (typeof passages)[number],
	);

describe("the model test's cost", () => {
	it("is printed before the first request", async () => {
		await start();
		expect(await runTest()).toBe(0);
		const cost = events.findIndex((line) => /Expected cost: \$\d/.test(line));
		expect(cost).toBeGreaterThanOrEqual(0);
		expect(cost).toBeLessThan(events.indexOf("chat"));
	});

	it("refuses a run expected to cost more than the limit", async () => {
		await start();
		expect(await runTest(["--limit", "0.0001"])).not.toBe(0);
		expect(printed()).toMatch(/Expected cost: \$\d.*over the spending limit/is);
		expect(fake.chats()).toEqual([]);
	});

	it("stops at the limit, counting what each answer really cost", async () => {
		await start({
			reply: (body) => {
				const reply = goodReply(body);
				return "content" in reply ? { ...reply, usage: { cost: 0.4 } } : reply;
			},
		});
		expect(await runTest(["--limit", "1", "--parallel", "1"])).not.toBe(0);
		expect(printed()).toMatch(/Stopped at the limit/);
		// Two answers cost $0.80; a third could pass $1.
		expect(fake.chats()).toHaveLength(2);
	});
});

describe("a model test run", () => {
	it("judges reminders against only the passage sent and fails on unsupported statements", async () => {
		const reminder = "The traveller walked home.";
		await start({
			reply: (body) => ({
				content: JSON.stringify(
					body.model === JUDGE
						? { verdicts: [{ number: 1, supported: false }] }
						: { reminder },
				),
			}),
		});
		expect(await runTest(["--kind", "reminder", "--passages", "1"])).toBe(0);
		const [request, judge] = chatBodies();
		expect(request?.messages[1]?.content).toBe(passages[0]?.text);
		expect(judge?.messages[0]?.content).toMatch(/every statement/i);
		expect(JSON.parse(judge?.messages[1]?.content ?? "")).toEqual({
			passage: passages[0]?.text,
			reminders: [{ number: 1, reminder }],
		});
		expect(printed()).toMatch(/0%.*fails/);
		expect(printed()).toMatch(/Catch me up waits/);
	});
	it("sends each model only the passage and its language, on the no-storage route", async () => {
		await start();
		expect(await runTest(["--models", `${QUICK},${BROKEN}`])).toBe(0);
		const quizzes = chatBodies().filter((body) => body.model !== JUDGE);
		expect(quizzes).toHaveLength(6);
		for (const model of [QUICK, BROKEN])
			for (const passage of spread(3))
				expect(quizzes).toContainEqual(
					quizRequest({ model, passage: passage.text, language: "en" }),
				);
		for (const chat of fake.chats()) {
			expect(chat.authorization).toBe(`Bearer ${KEY}`);
			const body = chat.body as AiRequest;
			expect(body.provider).toEqual(NO_STORAGE_PROVIDER);
			expect(body).not.toHaveProperty("tools");
		}
		expect(chatBodies().filter((body) => body.model === JUDGE)).toHaveLength(6);
	});

	it("asks a model to think first only when told to", async () => {
		await start();
		expect(await runTest(["--passages", "1", "--effort", "low"])).toBe(0);
		expect(chatBodies()[0]).toEqual(
			quizRequest({
				model: QUICK,
				passage: passages[0]?.text ?? "",
				language: "en",
				effort: "low",
			}),
		);
		expect(await runTest(["--effort", "most"])).not.toBe(0);
		expect(printed()).toMatch(/--effort must be none or low/);
	});

	it("says which models pass, and the judge counts against a model", async () => {
		await start({
			reply: (body): FakeReply => {
				if (body.model === BROKEN)
					return { content: "I cannot help with that." };
				return goodReply(body);
			},
		});
		expect(await runTest(["--models", `${QUICK},${BROKEN}`])).toBe(0);
		expect(printed()).toMatch(new RegExp(`${QUICK}.*100%.*passes`));
		expect(printed()).toMatch(new RegExp(`${BROKEN}.*0%.*fails`));
		expect(printed()).toMatch(new RegExp(`Cheapest that passes: ${QUICK}`));
		const results = (await readFile(join(out, "results.jsonl"), "utf8"))
			.trim()
			.split("\n");
		expect(results).toHaveLength(6);
		expect(await readFile(join(out, "report.md"), "utf8")).toMatch(/100%/);

		// A judge that finds one question in five unanswerable from the passage: 80%.
		await fake.close();
		events = [];
		await start({
			reply: (body) =>
				body.model === JUDGE
					? {
							content: JSON.stringify({
								verdicts: JSON.parse(judgeAll(body)).verdicts.map(
									(verdict: Record<string, unknown>, n: number) => ({
										...verdict,
										answerable: n !== 0,
									}),
								),
							}),
						}
					: goodReply(body),
		});
		expect(await runTest()).toBe(0);
		expect(printed()).toMatch(new RegExp(`${QUICK}.*80%.*fails`));
		expect(printed()).toMatch(/No model passes/);
	});

	it("counts a judge answer that is not the shape asked for as a failed question", async () => {
		await start({
			reply: (body) =>
				body.model === JUDGE
					? { content: '{"verdicts": "all fine"}' }
					: goodReply(body),
		});
		expect(await runTest()).toBe(0);
		expect(printed()).toMatch(new RegExp(`${QUICK}.*0%.*fails`));
	});

	it("says how many quizzes came up short, and why questions were dropped", async () => {
		await start({
			reply: (body) => {
				if (body.model === JUDGE) return goodReply(body);
				const quiz = JSON.parse(goodQuiz(body.messages[1]?.content ?? ""));
				quiz.questions = quiz.questions.slice(0, 5);
				quiz.questions[0].evidence = "Words the passage never held.";
				return { content: JSON.stringify(quiz) };
			},
		});
		expect(await runTest()).toBe(0);
		expect(printed()).toMatch(
			new RegExp(
				`${QUICK} dropped: evidence 3\\. Quizzes with fewer than 5 questions: 3\\.`,
			),
		);
	});

	it("records a model that errors, and carries on", async () => {
		await start({
			reply: (body) =>
				body.model === BROKEN ? { status: 503 } : goodReply(body),
		});
		expect(await runTest(["--models", `${QUICK},${BROKEN}`])).toBe(0);
		expect(printed()).toMatch(new RegExp(`${BROKEN}.*0%.*fails`));
		expect(printed()).toMatch(new RegExp(`${QUICK}.*100%.*passes`));
	});
});

describe("the questions to label", () => {
	it("are 100 questions in a spreadsheet, with their passages beside them", async () => {
		await start();
		expect(await runTest(["--passages", "50"])).toBe(0);
		const csv = (await readFile(join(out, "to-label.csv"), "utf8"))
			.trim()
			.split("\n");
		expect(csv[0]).toMatch(
			/^id,passage,question,A,B,C,D,marked answer,proving sentence,answerable \(y\/n\),one answer \(y\/n\),note$/,
		);
		expect(csv).toHaveLength(101);
		const labelled = new Set(csv.slice(1).map((row) => row.split(",")[1]));
		expect(labelled.size).toBeGreaterThan(30);
		const sheet = await readFile(join(out, "to-label-passages.md"), "utf8");
		expect(sheet).toContain(passages[0]?.text);
	});

	it("never start with a spreadsheet formula, whatever the model wrote", async () => {
		await start({
			reply: (body) => {
				if (body.model === JUDGE) return goodReply(body);
				const quiz = JSON.parse(goodQuiz(body.messages[1]?.content ?? ""));
				// A link would be refused by the quiz rules before it reached the sheet.
				quiz.questions[0].question = '=CONCAT("Cl","ick") what does it say?';
				quiz.questions[1].options[1] = "+1, said the model";
				return { content: JSON.stringify(quiz) };
			},
		});
		expect(await runTest()).toBe(0);
		const csv = await readFile(join(out, "to-label.csv"), "utf8");
		expect(csv).not.toMatch(/(^|,)"?[=+\-@]/m);
		expect(csv).toContain(`"'=CONCAT(""Cl"",""ick"") what does it say?"`);
	});

	it("give the judge's agreement with a person once labelled, with no key and no request", async () => {
		await start();
		expect(await runTest()).toBe(0);
		const file = join(out, "to-label.csv");
		const rows = (await readFile(file, "utf8")).trim().split("\n");
		// The judge passed every question: a person agrees on the first and not the second.
		rows[1] = rows[1]?.replace(/,,,$/, ",y,yes,") ?? "";
		rows[2] = rows[2]?.replace(/,,,$/, ",n,y,unclear") ?? "";
		await writeFile(file, `${rows.join("\n")}\n`);
		const before = fake.recorded.length;
		expect(await run(["agreement", "--out", out], {})).toBe(0);
		expect(printed()).toMatch(
			/agrees with your labels on 1 of 2 questions \(50%\)/,
		);
		expect(fake.recorded).toHaveLength(before);
	});
});

describe("the passages", () => {
	it("are 50 public-domain texts in the EU and the US, fiction, non-fiction and technical", () => {
		expect(passages).toHaveLength(50);
		expect(new Set(passages.map((each) => each.id)).size).toBe(50);
		for (const kind of ["fiction", "non-fiction", "technical"])
			expect(
				passages.filter((each) => each.kind === kind).length,
			).toBeGreaterThanOrEqual(15);
		for (const passage of passages) {
			// The EU protects a work for 70 years after its author's death; the US, in 2026, a
			// work first published in 1931 or later.
			expect(passage.authorDied, passage.id).toBeLessThanOrEqual(1955);
			expect(passage.firstPublished, passage.id).toBeLessThanOrEqual(1930);
			expect(passage.author, passage.id).toMatch(/\S/);
			expect(passage.source, passage.id).toMatch(
				/^https:\/\/www\.gutenberg\.org\/ebooks\/\d+$/,
			);
			expect(passage.language).toBe("en");
			const words = passage.text.split(/\s+/).length;
			expect(words, passage.id).toBeGreaterThanOrEqual(200);
			expect(passage.text.length, passage.id).toBeLessThanOrEqual(50_000);
		}
	});
});

// Attacks from the adversarial gate on ticket 115: ways the model test could pass a model it
// should not, or run when it should refuse.

describe("a service that refuses requests", () => {
	const refusing = (status: number, times: number) => {
		let left = times;
		const waits: number[] = [];
		const io = {
			fetch: ((input, init) => {
				if (String(input).endsWith("/chat/completions") && left-- > 0)
					return Promise.resolve(
						Response.json({ error: { message: "Slow down." } }, { status }),
					);
				return onlyFake(input, init);
			}) as typeof fetch,
			log: (line: string) => events.push(line),
			wait: async (ms: number) => {
				waits.push(ms);
			},
		};
		return { io, waits };
	};
	const args = () => [
		...["run", "--base-url", fake.baseUrl, "--out", out],
		...["--models", QUICK, "--judge", JUDGE, "--passages", "1"],
		...["--parallel", "1"],
	];

	it("waits and tries again when it is asked to slow down", async () => {
		await start();
		const { io, waits } = refusing(429, 2);
		expect(await main(args(), { OPENROUTER_API_KEY: KEY }, io)).toBe(0);
		expect(waits).toHaveLength(2);
		expect(printed()).toMatch(new RegExp(`${QUICK}.*passes`));
	});

	it("reports a refusal in the service's own words, as costing nothing", async () => {
		await start();
		const { io, waits } = refusing(400, 1);
		await main(args(), { OPENROUTER_API_KEY: KEY }, io);
		expect(waits).toHaveLength(0);
		expect(printed()).toContain("Spent: $0.0000.");
		const results = await readFile(join(out, "results.jsonl"), "utf8");
		expect(results).toContain("answered 400: Slow down.");
	});
});

describe("the 95% bar", () => {
	// The bar is 95% of the questions a reader would see: five a passage, so 100 questions
	// over 20 passages and 250 over 50. 95 of 100 is 95%; 237 of 250 is 94.8%, and 238 is 95.2%.
	it.each([
		[20, 5, "passes"],
		[20, 6, "fails"],
		[50, 12, "passes"],
		[50, 13, "fails"],
	] as const)(
		"%i passages with %i questions the judge rejects: %s",
		async (passagesCount, rejected, verdict) => {
			await start({ reply: judgeFailingFirst(rejected, JUDGE) });
			expect(await runTest(["--passages", String(passagesCount)])).toBe(0);
			expect(printed()).toMatch(new RegExp(`${QUICK}.*${verdict}`));
			expect(printed()).toMatch(
				verdict === "passes" ? /Cheapest that passes/ : /No model passes/,
			);
		},
		60_000,
	);
});

describe("a judge answer that is not exactly the shape asked for", () => {
	const verdict = { number: 1, answerable: true, one_answer: true };
	const fives = (
		change: (each: Record<string, unknown>, n: number) => unknown,
	) =>
		JSON.stringify({
			verdicts: [1, 2, 3, 4, 5].map((number, n) =>
				change({ ...verdict, number }, n),
			),
		});
	it.each([
		["a verdict missing", () => JSON.stringify({ verdicts: [verdict] })],
		["a number out of order", fives((each, n) => ({ ...each, number: 5 - n }))],
		[
			"a number as text",
			fives((each) => ({ ...each, number: String(each.number) })),
		],
		["a verdict as text", fives((each) => ({ ...each, one_answer: "true" }))],
		["a verdict as a number", fives((each) => ({ ...each, answerable: 1 }))],
		[
			"a verdict left out",
			fives((each) => ({ number: each.number, answerable: true })),
		],
		[
			"an extra field in place of one",
			fives((each) => ({ number: each.number, answerable: true, extra: true })),
		],
		["an extra field", fives((each) => ({ ...each, extra: true }))],
		[
			"an extra top-level key",
			() =>
				`{"verdicts":${fives((each) => each)
					.replace(/^\{"verdicts":/, "")
					.replace(/\}$/, "")},"all_good":true}`,
		],
		[
			"a verdict list inside a list",
			() => JSON.stringify({ verdicts: [fives((each) => each)] }),
		],
	] as const)("counts against the model: %s", async (_name, content) => {
		await start({
			reply: (body) =>
				body.model === JUDGE
					? { content: typeof content === "function" ? content() : content }
					: goodReply(body),
		});
		expect(await runTest()).toBe(0);
		expect(printed()).toMatch(new RegExp(`${QUICK}.*0%.*fails`));
	});
});

describe("the model test, given a route that answers oddly", () => {
	it("does not count a price it cannot read as free", async () => {
		// Without a price the cost of a call is unknown: the limit could never stop it.
		const unreadable = {
			...euEndpoint(),
			pricing: { prompt: null, completion: null },
		} as unknown as ReturnType<typeof euEndpoint>;
		await start({
			euEndpoints: () => [unreadable],
			reply: (body) => {
				const reply = goodReply(body);
				return "content" in reply
					? { ...reply, usage: { prompt_tokens: 1000, completion_tokens: 500 } }
					: reply;
			},
		});
		expect(await runTest(["--limit", "0.0001"])).not.toBe(0);
		expect(fake.chats()).toEqual([]);
	});

	it("does not take an endpoint with no tag for one that stores nothing", async () => {
		const untagged = {
			...euEndpoint(),
			tag: undefined,
		} as unknown as ReturnType<typeof euEndpoint>;
		await start({
			euEndpoints: () => [untagged],
			zdrEndpoints: () =>
				[QUICK, JUDGE].map((model) => ({
					name: `Fake Cloud | ${model}`,
					model_id: model,
				})),
		});
		expect(await runTest()).not.toBe(0);
		expect(fake.chats()).toEqual([]);
	});
});

describe("the judge's agreement with a person", () => {
	it("counts each question once, even when its row is copied", async () => {
		await start();
		expect(await runTest()).toBe(0);
		const file = join(out, "to-label.csv");
		const rows = (await readFile(file, "utf8")).trim().split("\n");
		// The judge passed every question: a person agrees on the first, not on the second.
		rows[1] = rows[1]?.replace(/,,,$/, ",y,y,") ?? "";
		rows[2] = rows[2]?.replace(/,,,$/, ",n,y,") ?? "";
		rows.push(rows[1] ?? "");
		await writeFile(file, `${rows.join("\n")}\n`);
		expect(await run(["agreement", "--out", out], {})).toBe(0);
		expect(printed()).toMatch(/agrees with your labels on 1 of 2 questions/);
	});
});
