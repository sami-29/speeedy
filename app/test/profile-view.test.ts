import { describe, expect, it } from "vitest";
import type { StoredSession } from "../src/lib/library/store.ts";
import {
	achievementsFor,
	earnedBySession,
} from "../src/lib/profile/history.ts";
import {
	earned,
	initialsOf,
	newIds,
	newlyEarned,
	nextUp,
	stillAhead,
} from "../src/lib/profile/view.ts";
import type { AchievementState } from "../src/lib/stats/achievements.ts";

const NOON = Date.parse("2026-11-01T12:00:00Z");
let nextId = 0;

const session = (fields: Partial<StoredSession> = {}): StoredSession => ({
	id: `s${++nextId}`,
	documentId: null,
	date: "2026-11-01",
	startedAt: NOON + nextId,
	activeMs: 60_000,
	wordsRead: 100,
	wpm: 100,
	...fields,
});

const history = (sessions: StoredSession[]) => ({
	sessions,
	trainingResults: [],
	documents: [],
	goalChanges: [],
});

const build = (sessions: StoredSession[]) =>
	achievementsFor(history(sessions), "UTC");

const ids = (list: readonly AchievementState[]) => list.map((each) => each.id);

describe("Next up", () => {
	it("shows three for a reader who has earned nothing yet, one per series", () => {
		const list = build([]);
		const next = nextUp(list);
		expect(next).toHaveLength(3);
		expect(new Set(next.map((each) => each.series)).size).toBe(3);
		for (const each of next) expect(each.earnedAt).toBeUndefined();
	});

	it("shows two once anything is earned, the nearest to unlocking first", () => {
		// 1,200 words in all (1k earned), best 268 wpm over 500 words, 30 minutes at most.
		const list = build([
			session({ wordsRead: 700, wpm: 268, activeMs: 30 * 60_000 }),
			session({ wordsRead: 500, wpm: 200 }),
		]);
		const next = nextUp(list);
		expect(ids(next)).toEqual(["speed-300", "long-haul"]);
	});

	it("takes the best locked achievement of each series, never two of one", () => {
		const list = build([session({ wordsRead: 9_000, wpm: 100 })]);
		const next = nextUp(list);
		// 10k is the nearest words goal (0.9); 100k and 1M are further along the same series.
		expect(ids(next)[0]).toBe("words-10000");
		expect(next.filter((each) => each.series === "words")).toHaveLength(1);
	});

	it("leaves out everything earned", () => {
		const list = build([session({ wordsRead: 1_500 })]);
		expect(ids(nextUp(list))).not.toContain("words-1000");
	});
});

describe("Earned and Still ahead", () => {
	it("lists only the earned ones, in the shelf's order", () => {
		const list = build([
			session({ wordsRead: 1_500, wpm: 320 }),
			session({ activeMs: 61 * 60_000 }),
		]);
		expect(ids(earned(list))).toEqual(["words-1000", "speed-300", "long-haul"]);
	});

	it("puts every locked achievement not in Next up under its series", () => {
		const list = build([session({ wordsRead: 1_500, wpm: 320 })]);
		const next = nextUp(list);
		const ahead = stillAhead(list, next);
		const listed = ahead.flatMap((group) => ids(group.items));
		expect(listed).toHaveLength(20 - earned(list).length - next.length);
		for (const id of ids(next)) expect(listed).not.toContain(id);
		for (const id of ids(earned(list))) expect(listed).not.toContain(id);
		expect(ahead.map((group) => group.series)).toEqual([
			"words",
			"speed",
			"streak",
			"finished",
			"playful",
		]);
	});
});

describe("New", () => {
	it("marks what was earned since the profile was last opened", () => {
		const before = build([session({ wordsRead: 1_500 })]);
		const opened = { at: NOON + 10_000, seen: ids(earned(before)) };
		const after = build([
			session({ wordsRead: 1_500 }),
			session({ wordsRead: 600, wpm: 320, startedAt: NOON + 20_000 }),
		]);
		expect(newIds(after, opened)).toEqual(["speed-300"]);
	});

	it("keeps an achievement New when its Session began before the profile was opened", () => {
		// The Session that earns Long haul starts, the profile is opened elsewhere, then the
		// Session ends and is saved: the earning record is dated before the visit.
		const opened = { at: NOON + 5_000, seen: [] };
		const after = build([session({ activeMs: 61 * 60_000, startedAt: NOON })]);
		expect(newIds(after, opened)).toEqual(["long-haul"]);
	});

	it("marks nothing once the profile has seen it", () => {
		const list = build([session({ wordsRead: 1_500 })]);
		expect(newIds(list, { at: NOON, seen: ids(earned(list)) })).toEqual([]);
	});

	it("marks everything earned for a reader who never opened the profile", () => {
		const list = build([session({ wordsRead: 1_500 })]);
		expect(newIds(list, null)).toEqual(["words-1000"]);
	});
});

describe("what a Session newly earned", () => {
	it("is what is earned after it and was not before", () => {
		const first = session({ wordsRead: 600 });
		const second = session({
			wordsRead: 600,
			documentId: "d1",
			finished: true,
		});
		const before = build([first]);
		const after = build([first, second]);
		expect(ids(newlyEarned(before, after))).toEqual([
			"words-1000",
			"finished-1",
		]);
	});

	it("is worked out from the history with and without that Session", () => {
		const first = session({ wordsRead: 600 });
		const second = session({
			wordsRead: 600,
			documentId: "d1",
			finished: true,
		});
		const third = session({ wordsRead: 10 });
		const all = history([first, second, third]);
		expect(
			ids(earnedBySession(history([first, second]), second.id, "UTC")),
		).toEqual(["words-1000", "finished-1"]);
		expect(earnedBySession(all, third.id, "UTC")).toEqual([]);
	});

	it("does not throw for a time zone the browser does not know", () => {
		const list = achievementsFor(history([session()]), "Mars/Olympus_Mons");
		expect(list).toHaveLength(20);
	});
});

describe("initials", () => {
	it("takes the first letter of the first two words", () => {
		expect(initialsOf("Rowan Hale")).toBe("RH");
		expect(initialsOf("  ada  lovelace byron ")).toBe("AL");
		expect(initialsOf("Ada")).toBe("A");
	});

	it("is empty without a name, and never an emoji", () => {
		expect(initialsOf("")).toBe("");
		expect(initialsOf("   ")).toBe("");
		expect(initialsOf("\u{1F431} Cat")).toBe("C");
		expect(initialsOf("\u{1F431}")).toBe("");
	});

	it("keeps a letter outside Latin whole", () => {
		expect(initialsOf("Émile Zola")).toBe("ÉZ");
		expect(initialsOf("Юлия")).toBe("Ю");
	});
});
