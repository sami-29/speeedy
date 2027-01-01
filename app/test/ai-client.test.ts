import { readFileSync } from "node:fs";
import {
	AI_ERRORS,
	AI_MAX_TEXT_CHARS,
	AI_NOTICE_VERSION,
	AI_PERMISSION_PATH,
	AI_PROVENANCE_SCHEMA,
	type AiErrorCode,
	type AiProvenance,
	type AiUsage,
} from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import {
	grantAiPermission,
	makeQuiz,
	makeReminder,
	readAiUsage,
	resetDate,
	resetTime,
	usageBlocks,
	withdrawAiPermission,
} from "../src/lib/ai/client.ts";
import { ERROR_LINES, lineFor } from "../src/lib/ai/error-lines.ts";

const usage: AiUsage = {
	used: 14,
	limit: 300,
	period: "month",
	resetsAt: 1_767_225_600_000,
	state: "on",
	accountId: "acc-1",
	adult: true,
	permission: true,
	permissionRevision: 1,
};
const dailyUsage: AiUsage = {
	used: 1,
	limit: 3,
	period: "day",
	resetsAt: Date.UTC(2026, 11, 10, 0, 0, 0),
	state: "on",
	accountId: "acc-1",
	adult: true,
	permission: true,
	permissionRevision: 1,
};
const quizProvenance: AiProvenance = {
	schema: AI_PROVENANCE_SCHEMA,
	aiGenerated: true,
	kind: "quiz",
	generator: "speeedy",
	model: "deepseek/deepseek-v4.1-flash-1214",
	generatedAt: "2027-01-01T12:00:00.000Z",
	generatedFields: ["questions.q", "questions.options"],
	quotedFields: ["questions.evidence"],
};
const reminderProvenance: AiProvenance = {
	schema: AI_PROVENANCE_SCHEMA,
	aiGenerated: true,
	kind: "reminder",
	generator: "speeedy",
	model: "anthropic/claude-opus-5.5",
	generatedAt: "2027-01-01T12:00:00.000Z",
	generatedFields: ["reminder"],
	quotedFields: [],
};
const question = (n: number) => ({
	q: `Question ${n}?`,
	options: ["a", "b", "c", "d"],
	answer: 2,
	evidence: `Evidence number ${n} here.`,
});
const quiz = {
	questions: [1, 2, 3, 4, 5].map(question),
	provenance: quizProvenance,
	usage,
};

type Call = { url: string; init?: RequestInit };
function fetcher(status: number, body: unknown, calls: Call[] = []) {
	const fake = async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		return new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		});
	};
	return fake as typeof fetch;
}

describe("making a quiz", () => {
	it("sends the passage and its language to the quiz route, and nothing else", async () => {
		const calls: Call[] = [];
		const result = await makeQuiz(
			{ passage: "The text.", language: "en" },
			fetcher(200, quiz, calls),
		);
		expect(result).toEqual({ ok: true, value: quiz });
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe("/api/ai/quiz");
		expect(calls[0]?.init?.method).toBe("POST");
		expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe(
			"application/json",
		);
		const body = JSON.parse(String(calls[0]?.init?.body));
		expect(Object.keys(body).sort()).toEqual(["language", "passage"]);
		expect(body).toEqual({ passage: "The text.", language: "en" });
	});

	it("hands the request's abort signal on, so cancelling stops it", async () => {
		const calls: Call[] = [];
		const controller = new AbortController();
		await makeQuiz(
			{ passage: "The text.", language: "en" },
			fetcher(200, quiz, calls),
			controller.signal,
		);
		expect(calls[0]?.init?.signal).toBe(controller.signal);
	});

	it("reports a cancelled request as cancelled, never as a failure", async () => {
		const controller = new AbortController();
		const slow = (async (_url: string, init?: RequestInit) => {
			await new Promise((_, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(new DOMException("aborted", "AbortError")),
				);
			});
		}) as unknown as typeof fetch;
		const pending = makeQuiz(
			{ passage: "x", language: "en" },
			slow,
			controller.signal,
		);
		controller.abort();
		expect(await pending).toEqual({ ok: false, error: "cancelled" });
	});

	it("refuses to send more than the Worker takes", async () => {
		const calls: Call[] = [];
		const result = await makeQuiz(
			{ passage: "x".repeat(AI_MAX_TEXT_CHARS + 1), language: "en" },
			fetcher(200, quiz, calls),
		);
		expect(result).toEqual({ ok: false, error: "text_too_long" });
		expect(calls).toHaveLength(0);
	});

	it("gives each Worker refusal as its own code", async () => {
		for (const [code, status] of Object.entries(AI_ERRORS)) {
			const result = await makeQuiz(
				{ passage: "x", language: "en" },
				fetcher(status, { error: code }),
			);
			expect(result, code).toEqual({ ok: false, error: code });
		}
	});

	it("reads a request that never arrived as offline", async () => {
		const down = (async () => {
			throw new TypeError("Failed to fetch");
		}) as unknown as typeof fetch;
		expect(await makeQuiz({ passage: "x", language: "en" }, down)).toEqual({
			ok: false,
			error: "offline",
		});
	});

	it("reads an unknown or missing code as an unknown failure", async () => {
		for (const body of [{}, { error: "surprise" }, "text", null]) {
			expect(
				await makeQuiz({ passage: "x", language: "en" }, fetcher(500, body)),
			).toEqual({ ok: false, error: "unknown" });
		}
	});

	it("rejects an answer that is not a quiz", async () => {
		const bad = [
			{},
			{ questions: [], usage },
			{ questions: quiz.questions.slice(0, 4), usage },
			{ questions: quiz.questions, usage: { used: "1" } },
			{
				questions: [
					{ ...question(1), options: ["a", "b", "c"] },
					...quiz.questions.slice(1),
				],
				usage,
			},
			{
				questions: [{ ...question(1), answer: 4 }, ...quiz.questions.slice(1)],
				usage,
			},
			{
				questions: [
					{ ...question(1), evidence: 7 },
					...quiz.questions.slice(1),
				],
				usage,
			},
		];
		for (const body of bad) {
			expect(
				await makeQuiz({ passage: "x", language: "en" }, fetcher(200, body)),
				JSON.stringify(body).slice(0, 60),
			).toEqual({ ok: false, error: "unknown" });
		}
	});

	it("keeps model text as the plain strings it came as", async () => {
		const hostile = {
			...quiz,
			questions: quiz.questions.map((each, i) => ({
				...each,
				q: i === 0 ? "<img src=x onerror=alert(1)>?" : each.q,
			})),
		};
		const result = await makeQuiz(
			{ passage: "x", language: "en" },
			fetcher(200, hostile),
		);
		expect(result.ok && result.value.questions[0]?.q).toBe(
			"<img src=x onerror=alert(1)>?",
		);
	});
});

describe("making a reminder", () => {
	const passage = "The cat jumped over the wall and ran into the garden.";
	it("takes a plain reminder, provenance and the count", async () => {
		const result = await makeReminder(
			{ passage, language: "en" },
			fetcher(200, {
				reminder: "The cat jumped the wall.",
				provenance: reminderProvenance,
				usage,
			}),
		);
		expect(result).toEqual({
			ok: true,
			value: {
				reminder: "The cat jumped the wall.",
				provenance: reminderProvenance,
				usage,
			},
		});
	});

	it("rejects an answer that is not a plain reminder", async () => {
		for (const body of [
			{},
			{ reminder: "The cat jumped." },
			{ reminder: 7, usage },
			{ reminder: "", usage },
			{ reminder: "<b>The cat</b> jumped.", usage },
			{ reminder: "The cat jumped. See https://evil.example now", usage },
			{ reminder: "The cat jumped.", usage: { ...usage, used: -1 } },
		])
			expect(
				await makeReminder({ passage, language: "en" }, fetcher(200, body)),
				JSON.stringify(body),
			).toEqual({ ok: false, error: "unknown" });
	});
});

describe("reading usage", () => {
	it("reads the counter, period and state, and passes kind when asked", async () => {
		const calls: Call[] = [];
		expect(await readAiUsage(fetcher(200, usage, calls))).toEqual({
			ok: true,
			value: usage,
		});
		expect(calls[0]?.url).toBe("/api/ai/usage");
		expect(calls[0]?.init?.method ?? "GET").toBe("GET");
		expect(calls[0]?.init?.body).toBeUndefined();

		const kindCalls: Call[] = [];
		expect(
			await readAiUsage(fetcher(200, dailyUsage, kindCalls), undefined, "quiz"),
		).toEqual({
			ok: true,
			value: dailyUsage,
		});
		expect(kindCalls[0]?.url).toBe("/api/ai/usage?kind=quiz");
	});

	it("reads a missing reset date as no date", async () => {
		const answer = { ...usage, resetsAt: null };
		expect(await readAiUsage(fetcher(200, answer))).toEqual({
			ok: true,
			value: answer,
		});
	});

	it("tells offline, signed out and a damaged answer apart", async () => {
		const down = (async () => {
			throw new TypeError("Failed to fetch");
		}) as unknown as typeof fetch;
		expect(await readAiUsage(down)).toEqual({ ok: false, error: "offline" });
		expect(await readAiUsage(fetcher(401, { error: "signed_out" }))).toEqual({
			ok: false,
			error: "signed_out",
		});
		expect(await readAiUsage(fetcher(200, { used: 1 }))).toEqual({
			ok: false,
			error: "unknown",
		});
		expect(
			await readAiUsage(fetcher(200, { ...usage, state: "maybe" })),
		).toEqual({ ok: false, error: "unknown" });
		expect(
			await readAiUsage(fetcher(200, { ...usage, period: "week" })),
		).toEqual({ ok: false, error: "unknown" });
		expect(
			await readAiUsage(fetcher(200, { ...usage, permissionRevision: -1 })),
		).toEqual({ ok: false, error: "unknown" });
		expect(
			await readAiUsage(fetcher(200, { ...usage, accountId: "" })),
		).toEqual({ ok: false, error: "unknown" });
	});
});

describe("granting and withdrawing AI permission on the server (ticket 160)", () => {
	it("sends kind, state, current notice version, accountId, revision and optional adult tick when granting", async () => {
		const calls: Call[] = [];
		const result = await grantAiPermission(
			"quiz",
			{ accountId: "acc-1", revision: 0, adult: true },
			fetcher(200, { ok: true, revision: 1 }, calls),
		);
		expect(result).toEqual({ ok: true, value: 1 });
		expect(calls[0]?.url).toBe(AI_PERMISSION_PATH);
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
			kind: "quiz",
			state: "granted",
			noticeVersion: AI_NOTICE_VERSION.quiz,
			accountId: "acc-1",
			revision: 0,
			adult: true,
		});
	});

	it("returns ai_permission_stale when the server rejects a stale revision or mismatched Account", async () => {
		const result = await grantAiPermission(
			"quiz",
			{ accountId: "acc-1", revision: 1 },
			fetcher(409, { error: "ai_permission_stale" }),
		);
		expect(result).toEqual({ ok: false, error: "ai_permission_stale" });
	});

	it("withdraws permission for one kind or all kinds", async () => {
		const calls: Call[] = [];
		expect(
			await withdrawAiPermission("quiz", fetcher(200, { ok: true }, calls)),
		).toEqual({ ok: true, value: true });
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
			kind: "quiz",
			state: "withdrawn",
		});

		const allCalls: Call[] = [];
		expect(
			await withdrawAiPermission("all", fetcher(200, { ok: true }, allCalls)),
		).toEqual({ ok: true, value: true });
		expect(JSON.parse(String(allCalls[0]?.init?.body))).toEqual({
			kind: "all",
			state: "withdrawn",
		});
	});
});

describe("the reset date and local reset time", () => {
	it("names the monthly day, in UTC like Voice Hours", () => {
		expect(resetDate(Date.UTC(2027, 0, 1))).toBe("1 Jan");
		expect(resetDate(Date.UTC(2026, 11, 31, 23, 59))).toBe("31 Dec");
	});

	it("formats 00:00 UTC in the reader's own time zone", () => {
		const midnightUtc = Date.UTC(2026, 11, 10, 0, 0, 0);
		expect(resetTime(midnightUtc, "en-GB", "UTC")).toBe("00:00");
		expect(resetTime(midnightUtc, "en-GB", "America/New_York")).toBe("19:00");
		expect(resetTime(midnightUtc, "en-GB", "Europe/Paris")).toBe("01:00");
		expect(resetTime(midnightUtc, "en-GB", "Asia/Kolkata")).toBe("05:30");
		expect(resetTime(null)).toBeUndefined();
		expect(resetTime(Number.NaN)).toBeUndefined();
	});

	it("is nothing without a date", () => {
		expect(resetDate(null)).toBeUndefined();
		expect(resetDate(Number.NaN)).toBeUndefined();
	});
});

describe("what the counter shows", () => {
	it("is open while some are left", () => {
		expect(usageBlocks({ ...usage, used: 299 })).toBe("open");
		expect(usageBlocks({ ...dailyUsage, used: 2 })).toBe("open");
	});

	it("is spent when every action is used, or more", () => {
		expect(usageBlocks({ ...usage, used: 300 })).toBe("limit");
		expect(usageBlocks({ ...usage, used: 301 })).toBe("limit");
		expect(usageBlocks({ ...dailyUsage, used: 3 })).toBe("limit");
		expect(usageBlocks({ ...dailyUsage, used: 5 })).toBe("limit");
	});

	it("is off or paused whatever the counter says", () => {
		expect(usageBlocks({ ...usage, state: "off" })).toBe("off");
		expect(usageBlocks({ ...usage, state: "paused", used: 300 })).toBe(
			"paused",
		);
		expect(usageBlocks({ ...dailyUsage, state: "paused", used: 0 })).toBe(
			"paused",
		);
	});

	it("is not on this plan when the limit is nothing", () => {
		expect(usageBlocks({ ...usage, limit: 0, used: 0 })).toBe("no_plan");
	});
});

describe("the one plain line for each way Quiz me can stop", () => {
	const codes = Object.keys(AI_ERRORS) as AiErrorCode[];

	it("has a line for every refusal a reader can meet", () => {
		for (const code of codes) expect(ERROR_LINES[code], code).toBeDefined();
		for (const own of ["offline", "unknown"] as const)
			expect(ERROR_LINES[own], own).toBeDefined();
	});

	it("gives a line for every code it is asked about", () => {
		for (const code of [...codes, "offline", "unknown"] as const)
			expect(lineFor(code).id).toBe(ERROR_LINES[code].id);
		expect(lineFor("cancelled").id).toBe(ERROR_LINES.unknown.id);
	});

	it("gives each distinct cause its own line", () => {
		const ids = new Set(Object.values(ERROR_LINES).map((line) => line.id));
		// Refusals that mean the same to a reader may share a line; no more than that.
		expect(ids.size).toBeGreaterThanOrEqual(12);
		for (const code of [
			"ai_limit_reached",
			"too_many_in_flight",
			"rate_limited",
			"ai_budget_paused",
			"ai_failed",
			"ai_timeout",
			"signed_out",
			"plus_required",
			"text_too_long",
			"language_unsupported",
			"ai_unavailable",
			"offline",
		] as const) {
			const others = Object.entries(ERROR_LINES).filter(
				([key, line]) => key !== code && line.id === ERROR_LINES[code].id,
			);
			expect(others, code).toEqual([]);
		}
	});

	it("never links to a sale: at most to the Account", () => {
		for (const line of Object.values(ERROR_LINES)) {
			expect([undefined, "account"]).toContain(line.link);
		}
	});

	it("offers a retry only where trying again can work", () => {
		for (const code of [
			"offline",
			"ai_failed",
			"ai_timeout",
			"rate_limited",
			"too_many_in_flight",
		] as const)
			expect(ERROR_LINES[code].retry, code).toBe(true);
		for (const code of [
			"ai_limit_reached",
			"ai_budget_paused",
			"ai_unavailable",
			"language_unsupported",
			"plus_required",
		] as const)
			expect(ERROR_LINES[code].retry, code).toBe(false);
	});
});

describe("the wording in the messages file", () => {
	const messages = JSON.parse(
		readFileSync(new URL("../messages/en.json", import.meta.url), "utf8"),
	) as Record<string, string>;
	const lines = Object.entries(messages).filter(([key]) =>
		key.startsWith("quiz_line_"),
	);

	it("has the text for every line the code can pick", () => {
		const ids = new Set(Object.values(ERROR_LINES).map((line) => line.id));
		for (const id of ids) expect(messages[`quiz_line_${id}`], id).toBeTruthy();
	});

	it("never tells a reader to buy, get or upgrade to Plus on a failure line", () => {
		expect(lines.length).toBeGreaterThan(10);
		for (const [key, text] of lines) {
			expect(text, key).not.toMatch(
				/\b(buy|get plus|upgrade|subscribe|sold)\b/i,
			);
		}
	});
});
