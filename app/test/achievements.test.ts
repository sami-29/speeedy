import { shiftDate } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import type {
	StoredSession,
	TrainingResult,
} from "../src/lib/library/store.ts";
import { buildAchievements } from "../src/lib/stats/achievements.ts";
import { buildStatsView } from "../src/lib/stats/view.ts";

type History = Parameters<typeof buildAchievements>[0];

const DATE = "2026-11-01";
const NOON = Date.parse(`${DATE}T12:00:00Z`);
let nextId = 0;

const session = (fields: Partial<StoredSession> = {}): StoredSession => ({
	id: `s${++nextId}`,
	documentId: null,
	date: DATE,
	startedAt: NOON + nextId,
	activeMs: 1_000,
	wordsRead: 1,
	wpm: 60,
	...fields,
});

const document = (
	id: string,
	language: string,
	languageOverride: string | null = null,
) => ({ id, language, languageOverride });

const build = (
	sessions: readonly StoredSession[],
	input: Partial<History> = {},
) =>
	buildAchievements({
		sessions,
		trainingResults: [],
		documents: [],
		goalChanges: [],
		timeZone: "UTC",
		...input,
	});

const achievement = (
	id: string,
	sessions: readonly StoredSession[],
	input?: Partial<History>,
) => build(sessions, input).find((each) => each.id === id);

function locked(
	state: ReturnType<typeof achievement>,
	have: number,
	goal: number,
) {
	expect(state).toMatchObject({ progress: have / goal, sofar: { have, goal } });
	expect(state).not.toHaveProperty("earnedAt");
}

function earned(state: ReturnType<typeof achievement>, earnedAt: number) {
	expect(state).toMatchObject({ progress: 1, earnedAt });
}

describe("achievements", () => {
	it("returns exactly 20 unique, locked achievements for an empty history", () => {
		const states = build([]);
		expect(states.map(({ id, series }) => [id, series])).toEqual([
			["words-1000", "words"],
			["words-10000", "words"],
			["words-100000", "words"],
			["words-1000000", "words"],
			["speed-300", "speed"],
			["speed-450", "speed"],
			["speed-600", "speed"],
			["speed-800", "speed"],
			["streak-3", "streak"],
			["streak-7", "streak"],
			["streak-30", "streak"],
			["streak-100", "streak"],
			["finished-1", "finished"],
			["finished-10", "finished"],
			["night-owl", "playful"],
			["early-bird", "playful"],
			["long-haul", "playful"],
			["second-reading", "playful"],
			["two-languages", "playful"],
			["ten-drills", "playful"],
		]);
		for (const state of states) {
			expect(state.progress).toBe(0);
			expect(state.sofar.have).toBe(0);
			expect(state.sofar.goal).toBeGreaterThan(0);
			expect(state.sofar.unit).not.toBe("");
			expect(state).not.toHaveProperty("earnedAt");
		}
	});

	it.each([1_000, 10_000, 100_000, 1_000_000])(
		"earns %i words with the Session that first takes the total to the goal",
		(goal) => {
			const id = `words-${goal}`;
			const under = session({ wordsRead: goal - 1 });
			const crossing = session();
			const later = session({ wordsRead: goal });
			locked(achievement(id, [under]), goal - 1, goal);
			earned(achievement(id, [crossing, under]), crossing.startedAt);
			const history = Object.freeze([later, crossing, under]);
			const state = achievement(id, history);
			earned(state, crossing.startedAt);
			expect(state?.sofar.have).toBe(2 * goal);
		},
	);

	it.each([300, 450, 600, 800])(
		"earns %i wpm at the goal in a single Session with at least 500 words",
		(goal) => {
			const id = `speed-${goal}`;
			const tooShort = session({ wordsRead: 499, wpm: goal + 1 });
			const tooSlow = session({ wordsRead: 500, wpm: goal - 1 });
			const crossing = session({ wordsRead: 500, wpm: goal });
			const faster = session({ wordsRead: 501, wpm: goal + 10 });
			locked(achievement(id, [tooShort, tooSlow]), goal - 1, goal);
			earned(achievement(id, [crossing, tooShort]), crossing.startedAt);
			earned(achievement(id, [faster, crossing]), crossing.startedAt);
		},
	);

	it.each([3, 7, 30, 100])(
		"earns a %i-day Streak using the same Reading Days as Stats",
		(goal) => {
			const id = `streak-${goal}`;
			const history = Array.from({ length: goal }, (_, index) => {
				const date = shiftDate(DATE, index);
				return session({
					date,
					startedAt: Date.parse(`${date}T12:00:00Z`),
					activeMs: index === goal - 1 ? 59_999 : 60_000,
				});
			});
			const lastDay = shiftDate(DATE, goal - 1);
			const crossing = session({
				date: lastDay,
				startedAt: Date.parse(`${lastDay}T18:00:00Z`),
				activeMs: 1,
			});
			const goalChanges = [{ effectiveDate: DATE, changedAt: 0, minutes: 30 }];
			locked(achievement(id, history, { goalChanges }), goal - 1, goal);
			const sessions = [crossing, ...history];
			const stats = buildStatsView({ sessions, goalChanges, today: lastDay });
			expect(stats.today.goalMet).toBe(false);
			expect(stats.streak.best).toBe(goal);
			const state = achievement(id, sessions, { goalChanges });
			expect(state?.sofar.have).toBe(stats.streak.best);
			earned(state, crossing.startedAt);
		},
	);

	it("credits a Streak when a later Session fills a gap in recorded local dates", () => {
		const read = (day: number, hours: number) =>
			session({
				date: shiftDate(DATE, day),
				startedAt: NOON + hours * 3_600_000,
				activeMs: 60_000,
			});
		const crossing = read(1, 37);
		const sessions = [read(0, 0), read(2, 36), crossing];
		locked(achievement("streak-3", sessions.slice(0, 2)), 1, 3);
		earned(achievement("streak-3", sessions), crossing.startedAt);
	});

	it("counts distinct finished texts, including ones removed from the Library", () => {
		const finish = (documentId: string | null) =>
			session({ documentId, finished: true });
		const first = finish("first");
		const nine = [
			first,
			finish(null),
			finish("first"),
			session({ documentId: "partial" }),
			...Array.from({ length: 8 }, (_, index) => finish(`other-${index}`)),
		];
		const tenth = finish("tenth");
		locked(achievement("finished-1", [finish(null)]), 0, 1);
		earned(achievement("finished-1", nine), first.startedAt);
		locked(achievement("finished-10", nine), 9, 10);
		earned(achievement("finished-10", [tenth, ...nine]), tenth.startedAt);
	});

	it.each([
		["night-owl", "23:59:59.999", false],
		["night-owl", "00:00:00.000", true],
		["night-owl", "03:59:59.999", true],
		["night-owl", "04:00:00.000", false],
		["early-bird", "04:59:59.999", false],
		["early-bird", "05:00:00.000", true],
		["early-bird", "06:59:59.999", true],
		["early-bird", "07:00:00.000", false],
	] as const)(
		"%s at %s local time has earned status %s",
		(id, time, expected) => {
			// A summer date in Kathmandu whose stored date belonged to a different device zone.
			const startedAt = Date.parse(`2026-07-01T${time}+05:45`);
			const state = achievement(id, [session({ startedAt })], {
				timeZone: "Asia/Kathmandu",
			});
			if (expected) earned(state, startedAt);
			else locked(state, 0, 1);
		},
	);

	it("recomputes clock-based achievements when the same history changes time zones", () => {
		const startedAt = Date.parse("2026-11-01T05:00:00Z");
		const history = [session({ startedAt })];
		locked(achievement("night-owl", history), 0, 1);
		earned(achievement("early-bird", history), startedAt);
		const west = { timeZone: "America/New_York" };
		earned(achievement("night-owl", history, west), startedAt);
		locked(achievement("early-bird", history, west), 0, 1);
	});

	it("earns Long haul at 60 active minutes in one Session", () => {
		// Active time comes off a monotonic clock, so it can fall a hair under the line.
		const under = session({ activeMs: 3_599_999.999_999_999_5 });
		const short = session({ activeMs: 1 });
		const crossing = session({ activeMs: 3_600_000 });
		locked(achievement("long-haul", [short, under]), 59, 60);
		earned(achievement("long-haul", [crossing, under]), crossing.startedAt);
	});

	it("earns Second reading only on a second distinct finished Session of the same text", () => {
		const first = session({ documentId: "one", finished: true });
		const miss = session({ documentId: "one" });
		const other = session({ documentId: "two", finished: true });
		const second = session({ documentId: "one", finished: true });
		const under = [first, { ...first }, miss, other];
		locked(achievement("second-reading", under), 1, 2);
		earned(achievement("second-reading", [second, ...under]), second.startedAt);
	});

	it("earns Two languages from read documents, honouring a choice and ignoring und", () => {
		const documents = [
			document("one", "fr", "en"),
			document("two", "en"),
			document("three", "en", "und"),
			document("four", "und"),
			document("five", "und", "de"),
			document("unread", "fr"),
		];
		const under = ["one", "two", "three", "four", "removed"].map((documentId) =>
			session({ documentId }),
		);
		const crossing = session({ documentId: "five" });
		locked(achievement("two-languages", under, { documents }), 1, 2);
		earned(
			achievement("two-languages", [crossing, ...under], { documents }),
			crossing.startedAt,
		);
	});

	it("counts two regions or spellings of one language once", () => {
		const documents = [
			document("british", "en-GB"),
			document("american", "en", "en-US"),
			document("three-letter", "eng"),
			document("unknown-script", "und-Latn"),
			document("brazilian", "pt-BR"),
		];
		const english = [
			"british",
			"american",
			"three-letter",
			"unknown-script",
		].map((documentId) => session({ documentId }));
		const crossing = session({ documentId: "brazilian" });
		locked(achievement("two-languages", english, { documents }), 1, 2);
		earned(
			achievement("two-languages", [...english, crossing], { documents }),
			crossing.startedAt,
		);
	});

	it("keeps Two languages and its date when a document leaves the Library", () => {
		const french = session({ documentId: "roman", language: "fr" });
		const english = session({ documentId: "essay", language: "en" });
		const documents = [document("roman", "fr"), document("essay", "en")];
		const kept = achievement("two-languages", [french, english], { documents });
		earned(kept, english.startedAt);
		for (const left of [[documents[0]], [documents[1]], []]) {
			expect(
				achievement("two-languages", [french, english], { documents: left }),
			).toEqual(kept);
		}
	});

	it("reads a kept document's language now, whatever its Sessions recorded", () => {
		// An English book detected as German, read once, then corrected to English.
		const misread = session({ documentId: "book", language: "de" });
		const english = session({ documentId: "essay", language: "en" });
		const corrected = [document("book", "de", "en"), document("essay", "en")];
		locked(
			achievement("two-languages", [misread, english], {
				documents: corrected,
			}),
			1,
			2,
		);
		// Marking it und takes its Sessions out of the count.
		locked(
			achievement("two-languages", [misread, english], {
				documents: [document("book", "de", "und"), document("essay", "en")],
			}),
			1,
			2,
		);
		// Two documents both misread as English, corrected to two languages: no rereading.
		const first = session({ documentId: "roman", language: "en" });
		const second = session({ documentId: "novela", language: "en" });
		earned(
			achievement("two-languages", [first, second], {
				documents: [
					document("roman", "en", "fr"),
					document("novela", "en", "es"),
				],
			}),
			second.startedAt,
		);
	});

	it("reads a deleted document's Sessions by the language they recorded", () => {
		const french = session({ documentId: "gone", language: "fr" });
		const english = session({ documentId: "essay", language: "en" });
		earned(
			achievement("two-languages", [french, english], {
				documents: [document("essay", "en")],
			}),
			english.startedAt,
		);
		locked(
			achievement("two-languages", [french, session({ documentId: "gone" })], {
				documents: [],
			}),
			1,
			2,
		);
	});

	it("counts an older Session with no recorded language by its document, while it is kept", () => {
		const recorded = session({ documentId: "roman", language: "fr" });
		const older = session({ documentId: "essay" });
		earned(
			achievement("two-languages", [recorded, older], {
				documents: [document("essay", "en-GB")],
			}),
			older.startedAt,
		);
		locked(
			achievement("two-languages", [recorded, older], { documents: [] }),
			1,
			2,
		);
	});

	it("leaves every badge unchanged when unknown Training results arrive", () => {
		const nine = Array.from({ length: 9 }, (_, i) => ({
			id: `sprint-${i}`,
			completedAt: i,
			kind: "sprints",
			scores: {},
		}));
		const other = ["lesson", "quiz", "quiz-me", "typing"].map((kind, i) => ({
			id: kind,
			completedAt: 9 + i,
			kind,
			scores: {},
		}));
		expect(build([], { trainingResults: [...nine, ...other] })).toEqual(
			build([], { trainingResults: nine }),
		);
	});

	it("earns Ten drills at the tenth sprint or chunk-width practice", () => {
		const drill = (completedAt: number, kind = "sprints"): TrainingResult => ({
			id: `drill-${completedAt}`,
			completedAt,
			kind,
			scores: {},
		});
		const nine = [
			drill(0, "benchmark"),
			...Array.from({ length: 9 }, (_, i) => drill(i + 1)),
		];
		locked(achievement("ten-drills", [], { trainingResults: nine }), 9, 10);
		earned(
			achievement("ten-drills", [], {
				trainingResults: [drill(11), drill(10, "chunk-width"), ...nine],
			}),
			10,
		);
	});

	it("keeps an unlock whose record time is zero", () => {
		earned(achievement("night-owl", [session({ startedAt: 0 })]), 0);
	});

	it("gives the same output whatever order the records arrive in", () => {
		// Two devices can record two Sessions in the same millisecond, a day apart by date.
		const sessions = Array.from({ length: 12 }, (_, index) =>
			session({
				documentId: `doc-${index % 3}`,
				date: shiftDate(DATE, index % 4),
				startedAt: NOON + Math.floor(index / 2),
				activeMs: 60_000 + index / 7,
				wordsRead: 600,
				wpm: 300 + index * 50,
				finished: true,
			}),
		);
		const documents = [document("doc-0", "en"), document("doc-1", "fr")];
		const forwards = build(sessions, { documents });
		const backwards = build([...sessions].reverse(), {
			documents: [...documents].reverse(),
		});
		expect(backwards).toEqual(forwards);
	});

	it("leaves a start time no calendar holds out of the clock rules", () => {
		const broken = session({ startedAt: 1e20, wordsRead: 1_000 });
		const states = build([broken]);
		const state = (id: string) => states.find((each) => each.id === id);
		locked(state("night-owl"), 0, 1);
		locked(state("early-bird"), 0, 1);
		earned(state("words-1000"), broken.startedAt);
	});

	it("refuses a time zone it does not know", () => {
		expect(() => build([], { timeZone: "Mars/Olympus_Mons" })).toThrow(
			RangeError,
		);
	});
});
