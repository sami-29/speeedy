import { AI_PROVENANCE_SCHEMA, type AiProvenance } from "@speeedy/contracts";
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

	it("preserves machine-readable provenance and still opens legacy quizzes saved without it (ticket 160)", async () => {
		const env = setup();
		const provenance: AiProvenance = {
			schema: AI_PROVENANCE_SCHEMA,
			aiGenerated: true,
			kind: "quiz",
			generator: "speeedy",
			model: "deepseek/deepseek-v4.1-flash-1214",
			generatedAt: "2027-01-01T12:00:00.000Z",
			generatedFields: ["questions.q", "questions.options"],
			quotedFields: ["questions.evidence"],
		};
		await saveQuiz(env, quiz({ provenance }));
		// Legacy quiz saved before ticket 160 has no provenance field.
		await saveQuiz(env, quiz());
		const listed = await listQuizzes(env.cache, "h1");
		expect(listed).toHaveLength(2);
		expect(listed.find((q) => q.id === "q1")?.provenance).toEqual(provenance);
		expect(listed.find((q) => q.id === "q2")?.provenance).toBeUndefined();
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

// Attacks from the adversarial gate on ticket 115: what is read back from the device may be
// damaged, and the quiz view keys its questions by their text and its options by theirs, so
// a repeat in either breaks it (the ticket's "the app's question form also breaks on repeats").
describe("reading back a quiz that breaks the rules", () => {
	const good = {
		language: "en",
		lead: "Sentence 1.",
		start: { block: 0, offset: 0 },
		wpm: 240,
		questions: [1, 2, 3, 4, 5].map(question),
		places: [null, null, null, null, null],
	};
	/** Plants a record the public API would refuse, straight into the cache. */
	const plant = async (data: Record<string, unknown>) => {
		const env = setup();
		await env.cache.put({
			id: "planted",
			kind: "quiz",
			contentHash: "h1",
			savedAt: 5,
			data: { ...good, ...data },
		});
		return env.cache;
	};
	const withQuestion = (n: number, change: Record<string, unknown>) =>
		[1, 2, 3, 4, 5].map((each, i) =>
			i === n ? { ...question(each), ...change } : question(each),
		);

	it("skips a quiz that asks the same question twice", async () => {
		const cache = await plant({ questions: [1, 1, 3, 4, 5].map(question) });
		expect(await listQuizzes(cache, "h1")).toEqual([]);
	});

	it("skips a quiz with two options the same", async () => {
		const cache = await plant({
			questions: withQuestion(0, { options: ["a", "b", "b", "d"] }),
		});
		expect(await listQuizzes(cache, "h1")).toEqual([]);
	});

	it("skips a quiz with a question or an option that is empty or enormous", async () => {
		for (const change of [
			{ q: "" },
			{ q: "x".repeat(1_000_000) },
			{ options: ["a", "", "c", "d"] },
			{ options: ["a", "b", "c", "x".repeat(1_000_000)] },
			{ evidence: "" },
		])
			expect(
				await listQuizzes(
					await plant({ questions: withQuestion(2, change) }),
					"h1",
				),
				JSON.stringify(change).slice(0, 40),
			).toEqual([]);
	});

	const attempt = (change: Record<string, unknown>) => ({
		answers: [1, 1, 1, 1, 1],
		thrown: [],
		right: 5,
		counted: 5,
		...change,
	});
	it("skips an attempt that counts more questions than the quiz holds", async () => {
		const cache = await plant({ attempt: attempt({ right: 99, counted: 99 }) });
		expect(await listQuizzes(cache, "h1")).toEqual([]);
	});

	it("skips an attempt whose count ignores the questions thrown out", async () => {
		// Two of five thrown out leaves three to count, not five.
		const cache = await plant({
			attempt: attempt({
				thrown: [
					{ question: 0, reason: "unclear" },
					{ question: 1, reason: "unclear" },
				],
			}),
		});
		expect(await listQuizzes(cache, "h1")).toEqual([]);
	});

	it("skips an attempt that throws one question out twice", async () => {
		const cache = await plant({
			attempt: attempt({
				thrown: [
					{ question: 0, reason: "unclear" },
					{ question: 0, reason: "not_in_text" },
				],
				// Four count (the first is out), and all four are right.
				right: 4,
				counted: 4,
			}),
		});
		expect(await listQuizzes(cache, "h1")).toEqual([]);
	});

	it("skips an attempt whose right answers are not the ones it recorded", async () => {
		// Every question's right option is 1 (see `question`); these answers are all 0.
		const cache = await plant({
			attempt: attempt({ answers: [0, 0, 0, 0, 0], right: 5, counted: 5 }),
		});
		expect(await listQuizzes(cache, "h1")).toEqual([]);
	});

	it("keeps an attempt whose numbers agree with its answers", async () => {
		const cache = await plant({
			attempt: attempt({
				answers: [1, 0, 1, null, 1],
				thrown: [{ question: 1, reason: "unclear" }],
				right: 3,
				counted: 4,
			}),
		});
		expect(await listQuizzes(cache, "h1")).toHaveLength(1);
	});
});

describe("keeping a quiz made just now", () => {
	it("is never the one the cap removes, however the clock moved", async () => {
		const env = setup();
		for (let i = 0; i < SAVED_QUIZZES_PER_DOCUMENT; i++)
			await saveQuiz(
				{ ...env, now: () => 5_000 + i, newId: () => `old${i}` },
				quiz(),
			);
		// The clock was set back (a time sync, a new time zone typed in by hand).
		const saved = await saveQuiz(
			{ ...env, now: () => 1_000, newId: () => "new" },
			quiz(),
		);
		const ids = (await listQuizzes(env.cache, "h1")).map((each) => each.id);
		// Either it is reported as not kept, or it is there: never "kept" and gone.
		expect(saved === undefined || ids.includes("new")).toBe(true);
		expect(ids).toHaveLength(SAVED_QUIZZES_PER_DOCUMENT);
	});

	it("is never the one the cap removes, when two are made in the same millisecond", async () => {
		const env = setup();
		let last: string | undefined;
		for (let i = 0; i <= SAVED_QUIZZES_PER_DOCUMENT; i++) {
			const saved = await saveQuiz(
				{ ...env, now: () => 7, newId: () => `s${i}` },
				quiz(),
			);
			last = saved?.id;
		}
		const ids = (await listQuizzes(env.cache, "h1")).map((each) => each.id);
		expect(ids).toContain(last);
	});

	it("can still record its first attempt", async () => {
		const env = setup();
		for (let i = 0; i < SAVED_QUIZZES_PER_DOCUMENT; i++)
			await saveQuiz(
				{ ...env, now: () => 5_000 + i, newId: () => `old${i}` },
				quiz(),
			);
		const saved = await saveQuiz(
			{ ...env, now: () => 1_000, newId: () => "new" },
			quiz(),
		);
		if (saved)
			expect(
				await recordAttempt(env.cache, saved.id, {
					answers: [1, 1, 1, 1, 1],
					thrown: [],
					right: 5,
					counted: 5,
				}),
			).toBe("first");
	});
});

describe("placing a proving sentence again, from a place that has slipped", () => {
	const doc = {
		blocks: [
			{
				kind: "paragraph" as const,
				text: "xHale had been here today.",
				spans: [],
			},
		],
	};
	it("gives nothing when the place is in the middle of a word", () => {
		// One character too far: the link would land inside "xHale", not on a sentence.
		expect(
			placeStillHolds(
				doc,
				{ block: 0, offset: 1 },
				"Hale had been here today.",
			),
		).toBeUndefined();
	});
});
