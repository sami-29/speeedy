import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importLegacy } from "../src/lib/legacy-import/import.ts";
import { parseLegacyText } from "../src/lib/legacy-import/parse.ts";
import { convertPosition } from "../src/lib/legacy-import/position.ts";
import type { LegacyPayload } from "../src/lib/legacy-import/types.ts";
import {
	createLibraryStore,
	type LibraryStore,
} from "../src/lib/library/store.ts";

let counter = 0;
let store: LibraryStore;
const opened: LibraryStore[] = [];

beforeEach(() => {
	store = createLibraryStore({ name: `legacy-import-${++counter}` });
	opened.push(store);
});

afterEach(() => {
	for (const each of opened.splice(0)) each.close();
});

const memory = () => {
	const map = new Map<string, string>();
	return {
		map,
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => void map.set(key, value),
	};
};

// A 1.x `SavedDocument`: the full plain text, paragraphs split by a blank line.
const legacyDoc = (
	id: string,
	text: string,
	extra: Record<string, unknown> = {},
) => ({
	id,
	title: `Title of ${id}`,
	text,
	wordCount: text.split(/\s+/).length,
	savedAt: "2026-03-01T10:00:00.000Z",
	resumeWordIndex: 0,
	completionPercent: 0,
	...extra,
});

const payload = (
	documents: unknown[],
	extra: Partial<LegacyPayload> = {},
): LegacyPayload => ({
	documents,
	profile: null,
	lastDocumentId: null,
	...extra,
});

const run = (
	data: LegacyPayload,
	storage: ReturnType<typeof memory> | undefined = memory(),
) =>
	importLegacy(data, {
		library: store,
		storage,
		parse: parseLegacyText,
		now: () => 9_000_000_000_000,
	});

const TEXT_A = "First paragraph here.\n\nSecond paragraph follows it.";
const TEXT_B = "Another document entirely.\n\nWith two paragraphs as well.";

describe("documents", () => {
	it("imports each document as paragraph blocks, keeping its title", async () => {
		const result = await run(payload([legacyDoc("a", TEXT_A)]));
		expect(result.documents).toEqual({ imported: 1, duplicate: 0, skipped: 0 });
		const [meta] = await store.list();
		expect(meta?.title).toBe("Title of a");
		expect(meta?.source).toBe("own");
		const loaded = await store.load(meta?.id ?? "");
		expect(loaded?.document.blocks.map((block) => block.kind)).toEqual([
			"paragraph",
			"paragraph",
		]);
		expect(
			loaded?.document.blocks.map((block) =>
				"text" in block ? block.text : "",
			),
		).toEqual(["First paragraph here.", "Second paragraph follows it."]);
		expect(["en", "und"]).toContain(meta?.language);
	});

	it("deduplicates by content: the same text twice is kept once", async () => {
		const result = await run(
			payload([
				legacyDoc("a", TEXT_A),
				legacyDoc("b", TEXT_A),
				legacyDoc("c", TEXT_B),
			]),
		);
		expect(result.documents).toEqual({ imported: 2, duplicate: 1, skipped: 0 });
		expect(await store.list()).toHaveLength(2);
	});

	it("treats text that differs only in spacing as the same document", async () => {
		const result = await run(
			payload([
				legacyDoc("a", TEXT_A),
				legacyDoc(
					"b",
					"First paragraph here.\n\n\nSecond   paragraph follows it.\n",
				),
			]),
		);
		expect(result.documents.imported).toBe(1);
		expect(result.documents.duplicate).toBe(1);
	});

	it("is safe to run again after an interruption: nothing is added twice", async () => {
		const data = payload([legacyDoc("a", TEXT_A), legacyDoc("b", TEXT_B)]);
		await run(data);
		const again = await run(data);
		expect(again.documents).toEqual({ imported: 0, duplicate: 2, skipped: 0 });
		expect(await store.list()).toHaveLength(2);
	});

	it("leaves a document already in the Library as it is", async () => {
		const parsed = await parseLegacyText(TEXT_A);
		if (!parsed.ok) throw new Error("fixture does not parse");
		const { meta } = await store.addDocument({
			document: parsed.document,
			title: "My own title",
			language: "en",
		});
		await store.savePosition(meta.id, { block: 1, offset: 3 }, 0.6);
		const result = await run(
			payload([
				legacyDoc("a", TEXT_A, { resumeWordIndex: 1, completionPercent: 20 }),
			]),
		);
		expect(result.documents.duplicate).toBe(1);
		const kept = await store.get(meta.id);
		expect(kept?.title).toBe("My own title");
		expect(kept?.position).toEqual({ block: 1, offset: 3 });
	});

	it("skips what cannot be read, and counts it", async () => {
		const result = await run(
			payload([
				null,
				"text",
				{ id: "x" },
				legacyDoc("empty", "   \n\n  "),
				{ ...legacyDoc("no-text", ""), text: 12 },
				legacyDoc("good", TEXT_B),
			]),
		);
		expect(result.documents.imported).toBe(1);
		expect(result.documents.skipped).toBe(5);
		expect(await store.list()).toHaveLength(1);
	});

	it("names a document that has no title from its first words", async () => {
		await run(payload([legacyDoc("a", TEXT_A, { title: "   " })]));
		const [meta] = await store.list();
		expect(meta?.title).toBe("First paragraph here.");
	});

	it("keeps the order and the dates of the 1.x Library", async () => {
		await run(
			payload([
				legacyDoc("old", TEXT_A, { savedAt: "2026-01-01T00:00:00.000Z" }),
				legacyDoc("new", TEXT_B, { savedAt: "2026-02-01T00:00:00.000Z" }),
			]),
		);
		const list = await store.list();
		expect(list.map((meta) => meta.title)).toEqual([
			"Title of new",
			"Title of old",
		]);
		expect(list[1]?.createdAt).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
	});

	it("imports more than twenty documents: 2.0 has no cap", async () => {
		const many = Array.from({ length: 30 }, (_, i) =>
			legacyDoc(`d${i}`, `Document number ${i} has its own words.`),
		);
		const result = await run(payload(many));
		expect(result.documents.imported).toBe(30);
		expect(await store.list()).toHaveLength(30);
	});
});

describe("positions", () => {
	const BOOK = Array.from(
		{ length: 40 },
		(_, i) => `Sentence number ${i + 1} has exactly ten plain words in it.`,
	)
		.reduce<string[]>((paragraphs, sentence, i) => {
			if (i % 10 === 0) paragraphs.push(sentence);
			else paragraphs[paragraphs.length - 1] += ` ${sentence}`;
			return paragraphs;
		}, [])
		.join("\n\n");

	it("converts the resume word and keeps the time it was saved", async () => {
		await run(
			payload([
				legacyDoc("book", BOOK, {
					resumeWordIndex: 237,
					completionPercent: 59,
					savedAt: "2026-03-01T10:00:00.000Z",
				}),
			]),
		);
		const [meta] = await store.list();
		const loaded = await store.load(meta?.id ?? "");
		const expected = convertPosition(
			loaded?.document ?? { version: 1, blocks: [] },
			"en",
			237,
			59,
		);
		expect(expected.basis).toBe("words");
		expect(meta?.position).toEqual(expected.position);
		expect(meta?.position.block).toBeGreaterThan(0);
		expect(meta?.progress).toBeCloseTo(expected.progress, 5);
		expect(meta?.lastReadAt).toBe(Date.parse("2026-03-01T10:00:00.000Z"));
		expect(meta?.positionChangedAt).toBe(
			Date.parse("2026-03-01T10:00:00.000Z"),
		);
	});

	it("leaves a document that was never read at its start, unread", async () => {
		await run(payload([legacyDoc("a", TEXT_A)]));
		const [meta] = await store.list();
		expect(meta?.position).toEqual({ block: 0, offset: 0 });
		expect(meta?.lastReadAt).toBeNull();
	});
});

describe("settings, goal and the last document", () => {
	const profile = (extra: Record<string, unknown> = {}) => ({
		id: "p",
		displayName: "Reader",
		goals: { type: "minutes", target: 20 },
		totalWordsRead: 123_456,
		currentStreak: 12,
		bestStreak: 40,
		sessions: [{ id: "s1", date: "2026-02-02T08:00:00.000Z", wordsRead: 900 }],
		settings: { wpm: 450, chunkSize: 2, theme: "dark" },
		...extra,
	});

	it("carries the settings of the profile into this device", async () => {
		const storage = memory();
		const result = await run(payload([], { profile: profile() }), storage);
		expect(result.settingsCarried).toBe(true);
		expect(JSON.parse(storage.map.get("speeedy.reader") ?? "{}")).toMatchObject(
			{
				wpm: 450,
				chunkSize: 2,
			},
		);
		expect(storage.map.get("speeedy.appearance")).toBe("dark");
	});

	it("carries a goal in minutes as the Daily Goal, once", async () => {
		const first = await run(payload([], { profile: profile() }));
		expect(first.dailyGoalCarried).toBe(true);
		const goals = await store.dailyGoalChanges();
		expect(goals).toHaveLength(1);
		expect(goals[0]?.minutes).toBe(20);
		expect(goals[0]?.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		const again = await run(payload([], { profile: profile() }));
		expect(again.dailyGoalCarried).toBe(false);
		expect(await store.dailyGoalChanges()).toHaveLength(1);
	});

	it("does not replace a Daily Goal the reader already set in 2.0", async () => {
		await store.setDailyGoal({ minutes: 5, effectiveDate: "2026-11-01" });
		const result = await run(payload([], { profile: profile() }));
		expect(result.dailyGoalCarried).toBe(false);
		expect(
			(await store.dailyGoalChanges()).map((goal) => goal.minutes),
		).toEqual([5]);
	});

	it("drops a goal in words", async () => {
		const result = await run(
			payload([], {
				profile: profile({ goals: { type: "words", target: 10_000 } }),
			}),
		);
		expect(result.dailyGoalCarried).toBe(false);
		expect(await store.dailyGoalChanges()).toEqual([]);
	});

	it("starts stats and Streaks fresh", async () => {
		await run(payload([legacyDoc("a", TEXT_A)], { profile: profile() }));
		expect(await store.sessions()).toEqual([]);
		expect(await store.trainingResults()).toEqual([]);
	});

	it("makes the last 1.x document the one /reader opens", async () => {
		const result = await run(
			payload([legacyDoc("a", TEXT_A), legacyDoc("b", TEXT_B)], {
				lastDocumentId: "b",
			}),
		);
		expect(result.lastDocumentCarried).toBe(true);
		const current = await store.currentId();
		expect((await store.get(current ?? ""))?.title).toBe("Title of b");
	});

	it("points at the kept copy when the last document was a duplicate", async () => {
		const result = await run(
			payload([legacyDoc("a", TEXT_A), legacyDoc("copy", TEXT_A)], {
				lastDocumentId: "copy",
			}),
		);
		expect(result.lastDocumentCarried).toBe(true);
		expect((await store.get((await store.currentId()) ?? ""))?.title).toBe(
			"Title of a",
		);
	});

	it("leaves /reader alone when the last document is unknown or one is already open", async () => {
		const none = await run(
			payload([legacyDoc("a", TEXT_A)], { lastDocumentId: "gone" }),
		);
		expect(none.lastDocumentCarried).toBe(false);
		expect(await store.currentId()).toBeNull();

		const parsed = await parseLegacyText(TEXT_B);
		if (!parsed.ok) throw new Error("fixture does not parse");
		const { meta } = await store.addDocument({
			document: parsed.document,
			title: "Mine",
			language: "en",
		});
		await store.setCurrent(meta.id);
		const again = await run(
			payload([legacyDoc("a", TEXT_A)], { lastDocumentId: "a" }),
		);
		expect(again.lastDocumentCarried).toBe(false);
		expect(await store.currentId()).toBe(meta.id);
	});

	it("works without a profile, and without storage", async () => {
		const result = await run(payload([legacyDoc("a", TEXT_A)]), undefined);
		expect(result.documents.imported).toBe(1);
		expect(result.settingsCarried).toBe(false);
	});
});
