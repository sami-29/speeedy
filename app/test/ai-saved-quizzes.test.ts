import { describe, expect, it } from "vitest";
import { memoryAiCache } from "../src/lib/ai/cache.ts";
import { leadOf, placeStillHolds } from "../src/lib/ai/passage-text.ts";
import {
	listQuizzes,
	type NewQuiz,
	recordAttempt,
	SAVED_QUIZZES_PER_DOCUMENT,
	saveQuiz,
} from "../src/lib/ai/saved-quizzes.ts";

const question = (n: number) => ({
	q: `Question ${n}?`,
	options: ["a", "b", "c", "d"] as [string, string, string, string],
	answer: 1 as const,
	evidence: `Sentence ${n}.`,
});

const quiz = (overrides: Partial<NewQuiz> = {}): NewQuiz => ({
	contentHash: "h1",
	language: "en",
	lead: "Sentence 1.",
	start: { block: 0, offset: 0 },
	wpm: 240,
	questions: [1, 2, 3, 4, 5].map(question),
	places: [{ block: 0, offset: 0 }, null, null, null, null],
	...overrides,
});

let clock = 1_000;
const setup = () => {
	clock = 1_000;
	let n = 0;
	return {
		cache: memoryAiCache(),
		now: () => clock++,
		newId: () => `q${++n}`,
	};
};

describe("saving a quiz", () => {
	it("keeps the questions, proofs and places under the document's content hash", async () => {
		const env = setup();
		const saved = await saveQuiz(env, quiz());
		expect(saved?.id).toBe("q1");
		const [back] = await listQuizzes(env.cache, "h1");
		expect(back).toMatchObject({
			id: "q1",
			contentHash: "h1",
			language: "en",
			lead: "Sentence 1.",
			start: { block: 0, offset: 0 },
			wpm: 240,
		});
		expect(back?.questions).toHaveLength(5);
		expect(back?.places[0]).toEqual({ block: 0, offset: 0 });
		expect(back?.places[1]).toBeNull();
		expect(back?.attempt).toBeUndefined();
	});

	it("lists the newest first, and one document's quizzes only", async () => {
		const env = setup();
		await saveQuiz(env, quiz());
		await saveQuiz(env, quiz());
		await saveQuiz(env, quiz({ contentHash: "h2" }));
		expect((await listQuizzes(env.cache, "h1")).map((each) => each.id)).toEqual(
			["q2", "q1"],
		);
		expect(await listQuizzes(env.cache, "h2")).toHaveLength(1);
	});

	it("keeps at most ten a document, the oldest going first", async () => {
		const env = setup();
		for (let i = 0; i < SAVED_QUIZZES_PER_DOCUMENT + 2; i++)
			await saveQuiz(env, quiz());
		const kept = await listQuizzes(env.cache, "h1");
		expect(kept).toHaveLength(SAVED_QUIZZES_PER_DOCUMENT);
		expect(kept.at(-1)?.id).toBe("q3");
	});

	it("keeps a quiz of another document's cap apart", async () => {
		const env = setup();
		for (let i = 0; i < SAVED_QUIZZES_PER_DOCUMENT + 1; i++)
			await saveQuiz(env, quiz());
		await saveQuiz(env, quiz({ contentHash: "h2" }));
		expect(await listQuizzes(env.cache, "h2")).toHaveLength(1);
	});

	it("is nothing, and throws nothing, when the cache will not keep it", async () => {
		const env = setup();
		const failing = { ...env.cache, put: async () => false };
		expect(await saveQuiz({ ...env, cache: failing }, quiz())).toBeUndefined();
	});

	it("is nothing without a content hash", async () => {
		const env = setup();
		expect(await saveQuiz(env, quiz({ contentHash: "" }))).toBeUndefined();
	});
});

describe("reading saved quizzes back", () => {
	it("skips a damaged record and a reminder, and lists the rest", async () => {
		const env = setup();
		await saveQuiz(env, quiz());
		await env.cache.put({
			id: "bad1",
			kind: "quiz",
			contentHash: "h1",
			savedAt: 9_999,
			data: { questions: "nope" },
		});
		await env.cache.put({
			id: "bad2",
			kind: "quiz",
			contentHash: "h1",
			savedAt: 9_998,
			data: null,
		});
		await env.cache.put({
			id: "rem",
			kind: "reminder",
			contentHash: "h1",
			savedAt: 9_997,
			data: { text: "so far" },
		});
		expect((await listQuizzes(env.cache, "h1")).map((each) => each.id)).toEqual(
			["q1"],
		);
	});

	it("skips a quiz whose question has the wrong shape", async () => {
		const env = setup();
		const saved = await saveQuiz(env, quiz());
		const item = await env.cache.get(saved?.id ?? "");
		const data = item?.data as { questions: { options: string[] }[] };
		data.questions[0] = {
			...data.questions[0],
			options: ["only one"],
		} as never;
		await env.cache.put({ ...(item as NonNullable<typeof item>), data });
		expect(await listQuizzes(env.cache, "h1")).toEqual([]);
	});
});

describe("recording the first attempt", () => {
	const attempt = {
		answers: [1, 0, 1, null, 1],
		thrown: [{ question: 1, reason: "unclear" as const }],
		right: 3,
		counted: 4,
	};

	it("keeps the answers and the questions thrown out, once", async () => {
		const env = setup();
		await saveQuiz(env, quiz());
		expect(await recordAttempt(env.cache, "q1", attempt)).toBe("first");
		const [back] = await listQuizzes(env.cache, "h1");
		expect(back?.attempt).toEqual(attempt);
	});

	it("leaves the first attempt alone when another is recorded", async () => {
		const env = setup();
		await saveQuiz(env, quiz());
		await recordAttempt(env.cache, "q1", attempt);
		expect(await recordAttempt(env.cache, "q1", { ...attempt, right: 4 })).toBe(
			"again",
		);
		expect((await listQuizzes(env.cache, "h1"))[0]?.attempt?.right).toBe(3);
	});

	it("says it does not know when the quiz is no longer kept", async () => {
		const env = setup();
		expect(await recordAttempt(env.cache, "gone", attempt)).toBe("unknown");
		expect(await listQuizzes(env.cache, "h1")).toEqual([]);
	});

	it("does not bring a quiz back that its document's deletion removed", async () => {
		const env = setup();
		await saveQuiz(env, quiz());
		await env.cache.removeByHash("h1");
		expect(await recordAttempt(env.cache, "q1", attempt)).toBe("unknown");
		expect(await env.cache.hashes()).toEqual([]);
	});
});

describe("placing a proving sentence again", () => {
	const doc = {
		blocks: [
			{
				kind: "paragraph" as const,
				text: "Intro line. The cat sat on the mat.",
				spans: [],
			},
			{ kind: "paragraph" as const, text: "Second block here.", spans: [] },
		],
	};

	it("keeps the place when the sentence is still there", () => {
		const at = { block: 0, offset: 12 };
		expect(placeStillHolds(doc, at, "The cat sat on the mat.")).toEqual(at);
	});

	it("ignores spacing and quote style, as the first search did", () => {
		const at = { block: 0, offset: 12 };
		expect(placeStillHolds(doc, at, "The  cat sat on the mat.")).toEqual(at);
	});

	it("gives nothing when the text there is not the sentence", () => {
		expect(
			placeStillHolds(doc, { block: 0, offset: 0 }, "The cat sat on the mat."),
		).toBeUndefined();
		expect(
			placeStillHolds(doc, { block: 1, offset: 0 }, "The cat sat on the mat."),
		).toBeUndefined();
	});

	it("gives nothing when the block or the offset is out of the document", () => {
		expect(
			placeStillHolds(doc, { block: 5, offset: 0 }, "Second block here."),
		).toBeUndefined();
		expect(
			placeStillHolds(doc, { block: 1, offset: 99 }, "Second block here."),
		).toBeUndefined();
		expect(
			placeStillHolds(doc, { block: -1, offset: 0 }, "Second block here."),
		).toBeUndefined();
	});

	it("gives nothing for no place", () => {
		expect(
			placeStillHolds(doc, undefined, "Second block here."),
		).toBeUndefined();
		expect(placeStillHolds(doc, null, "Second block here.")).toBeUndefined();
	});

	it("gives nothing for an empty sentence", () => {
		expect(placeStillHolds(doc, { block: 1, offset: 0 }, "")).toBeUndefined();
	});
});

describe("the lead of a quiz", () => {
	it("is the first words on one line", () => {
		expect(leadOf("  The cat\n\nsat   down. ")).toBe("The cat sat down.");
	});

	it("is cut at a word, with an ellipsis", () => {
		const lead = leadOf("word ".repeat(40), 20);
		expect(lead).toBe("word word word word…");
	});

	it("is cut inside one very long word", () => {
		expect(leadOf("x".repeat(100), 10)).toBe(`${"x".repeat(10)}…`);
	});

	it("does not split a character", () => {
		expect(leadOf("😀".repeat(30), 5)).toBe(`${"😀".repeat(5)}…`);
	});

	it("is empty for an empty text", () => {
		expect(leadOf("   ")).toBe("");
	});
});
