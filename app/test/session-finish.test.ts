import { describe, expect, it, vi } from "vitest";
import type { StoredSession } from "../src/lib/library/store.ts";
import {
	createSessionFinish,
	type Finish,
} from "../src/lib/reader/session-finish.ts";
import {
	type AchievementState,
	buildAchievements,
} from "../src/lib/stats/achievements.ts";
import type { EndedSession } from "../src/lib/stats/record.ts";

const stored: StoredSession = {
	id: "s1",
	documentId: null,
	date: "2026-11-01",
	startedAt: 1,
	activeMs: 60_000,
	wordsRead: 300,
	wpm: 300,
	finished: true,
};

const record = (finished: boolean) =>
	({ ...stored, finished }) as unknown as EndedSession["record"];

/** One real achievement, as the profile hands it over. */
const unlock: AchievementState = (() => {
	const first = buildAchievements({
		sessions: [stored],
		trainingResults: [],
		documents: [],
		goalChanges: [],
		timeZone: "UTC",
	}).find((each) => "earnedAt" in each);
	if (!first) throw new Error("one Session earns nothing");
	return first;
})();

function setup({ showAchievements = true } = {}) {
	const shown: (Finish | undefined)[] = [];
	const unlocksFor = vi.fn(async (_id: string) => [unlock]);
	const finish = createSessionFinish(
		{ showAchievements: () => showAchievements, unlocksFor },
		(next) => shown.push(next),
	);
	return { finish, shown, unlocksFor, last: () => shown.at(-1) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the Session-end panel", () => {
	it("opens only for a Session that reached the last word", async () => {
		const { finish, shown } = setup();
		finish.ended({ record: record(false), saved: Promise.resolve(stored) });
		await settle();
		expect(shown).toEqual([]);
	});

	it("opens at once, then shows what the saved Session earned", async () => {
		const { finish, shown, unlocksFor, last } = setup();
		finish.ended({ record: record(true), saved: Promise.resolve(stored) });
		expect(shown).toHaveLength(1);
		expect(shown[0]?.unlocks).toEqual([]);
		await settle();
		expect(unlocksFor).toHaveBeenCalledWith("s1");
		expect(last()?.unlocks.map((each) => each.id)).toEqual([unlock.id]);
	});

	it("asks for nothing when the reader hides achievements", async () => {
		const { finish, unlocksFor, last } = setup({ showAchievements: false });
		finish.ended({ record: record(true), saved: Promise.resolve(stored) });
		await settle();
		expect(unlocksFor).not.toHaveBeenCalled();
		expect(last()?.unlocks).toEqual([]);
	});

	it("stays closed when it was closed before the unlocks arrived", async () => {
		const { finish, last } = setup();
		finish.ended({ record: record(true), saved: Promise.resolve(stored) });
		finish.close();
		await settle();
		expect(last()).toBeUndefined();
	});

	it("shows no unlocks for a Session that could not be saved", async () => {
		const { finish, unlocksFor, last } = setup();
		finish.ended({ record: record(true), saved: Promise.resolve(undefined) });
		await settle();
		expect(unlocksFor).not.toHaveBeenCalled();
		expect(last()?.unlocks).toEqual([]);
	});

	it("keeps the panel open when the Library will not answer", async () => {
		const { finish, unlocksFor, last } = setup();
		unlocksFor.mockRejectedValueOnce(new Error("blocked"));
		finish.ended({ record: record(true), saved: Promise.resolve(stored) });
		await settle();
		expect(last()?.unlocks).toEqual([]);
	});
});
