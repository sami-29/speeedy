/**
 * Adversarial tests for the achievements function (ticket 84, gate:adversarial).
 *
 * Every expected value here comes from the 2026-12-03 amendment's achievements table, a
 * source cited beside it, or a hand calculation shown beside it. None is taken from running
 * `buildAchievements`. The reference model below is written from the table alone.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type {
	StoredSession,
	TrainingResult,
} from "../src/lib/library/store.ts";
import {
	type AchievementState,
	buildAchievements,
} from "../src/lib/stats/achievements.ts";
import { buildStatsView } from "../src/lib/stats/view.ts";

type History = Parameters<typeof buildAchievements>[0];

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const build = (input: Partial<History>) =>
	buildAchievements({
		sessions: [],
		trainingResults: [],
		documents: [],
		goalChanges: [],
		timeZone: "UTC",
		...input,
	});

const find = (states: readonly AchievementState[], id: string) => {
	const state = states.find((each) => each.id === id);
	if (state === undefined) throw new Error(`no achievement ${id}`);
	return state;
};

let nextId = 0;
const session = (fields: Partial<StoredSession> = {}): StoredSession => ({
	id: `adv-${++nextId}`,
	documentId: null,
	date: "2026-11-01",
	startedAt: Date.parse("2026-11-01T12:00:00Z"),
	activeMs: 1_000,
	wordsRead: 1,
	wpm: 60,
	...fields,
});

/** `YYYY-MM-DD` for a whole number of days after 1970-01-01, by hand from the epoch. */
const dateOfDay = (day: number) =>
	new Date(day * DAY).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------
// The reference model, written from the amendment's table ("Profile and achievements").
// ---------------------------------------------------------------------------------------

/**
 * Hand-checked primary languages. RFC 5646 section 2.2.1: the primary language subtag is
 * the first subtag, so a region (`en-GB`, `fr-CA`) or a script does not change the
 * language. ISO 639-2 (Library of Congress code list): `eng` is English (`en`), `fra` is
 * French (`fr`). `und` is "Undetermined" (ISO 639-2) and the table says it never counts.
 */
const PRIMARY: Record<string, string | null> = {
	en: "en",
	"en-GB": "en",
	"en-US": "en",
	eng: "en",
	fr: "fr",
	"fr-CA": "fr",
	fra: "fr",
	de: "de",
	und: null,
	"und-Latn": null,
};

type Doc = { id: string; language: string; languageOverride: string | null };

/** The hour of the day on a whole-hour UTC offset, by hand: no time-zone database. */
const hourAt = (epochMs: number, offsetHours: number) =>
	Math.floor(((((epochMs + offsetHours * HOUR) % DAY) + DAY) % DAY) / HOUR);

/**
 * The IANA name of a whole-hour offset. The `Etc/GMT` names invert the sign (POSIX): IANA
 * tz database, file `etcetera`, "Etc/GMT-14 is 14 hours ahead of UTC".
 */
const etcZone = (offsetHours: number) =>
	offsetHours === 0
		? "UTC"
		: offsetHours > 0
			? `Etc/GMT-${offsetHours}`
			: `Etc/GMT+${-offsetHours}`;

type Model = { have: number; earnedAt?: number };

function referenceModel(
	sessions: readonly StoredSession[],
	drills: readonly TrainingResult[],
	documents: readonly Doc[],
	offsetHours: number,
): Map<string, { goal: number; model: Model }> {
	// The order records happened in. Records of one instant share a start time, so which of
	// them is taken first cannot change `earnedAt`.
	const sorted = [...sessions].sort((a, b) => a.startedAt - b.startedAt);
	const prefixes = sorted.map((_, index) => sorted.slice(0, index + 1));

	/** `measure` over all records, and the start of the first prefix that reached `goal`. */
	const rule = (
		measure: (records: readonly StoredSession[]) => number,
		goal: number,
	): Model => {
		const have = measure(sorted);
		for (const prefix of prefixes) {
			if (measure(prefix) >= goal) {
				return { have, earnedAt: prefix[prefix.length - 1]?.startedAt };
			}
		}
		return { have };
	};

	const words = (records: readonly StoredSession[]) =>
		records.reduce((sum, each) => sum + each.wordsRead, 0);
	const speed = (records: readonly StoredSession[]) =>
		Math.max(
			0,
			...records
				.filter((each) => each.wordsRead >= 500)
				.map((each) => each.wpm),
		);
	// Stats' Reading Days: a date whose Sessions add up to at least 60 s of active time.
	const longestRun = (records: readonly StoredSession[]) => {
		const byDate = new Map<string, number>();
		for (const each of records) {
			byDate.set(each.date, (byDate.get(each.date) ?? 0) + each.activeMs);
		}
		const days = [...byDate]
			.filter(([, active]) => active >= MINUTE)
			.map(([date]) => Date.parse(`${date}T00:00:00Z`) / DAY)
			.sort((a, b) => a - b);
		let best = 0;
		let run = 0;
		for (let index = 0; index < days.length; index++) {
			run =
				index > 0 && days[index] === (days[index - 1] ?? 0) + 1 ? run + 1 : 1;
			best = Math.max(best, run);
		}
		return best;
	};
	const finishedTexts = (records: readonly StoredSession[]) =>
		new Set(
			records
				.filter((each) => each.finished && each.documentId !== null)
				.map((each) => each.documentId),
		).size;
	const startedBetween =
		(from: number, to: number) => (records: readonly StoredSession[]) =>
			records.some((each) => {
				const hour = hourAt(each.startedAt, offsetHours);
				return hour >= from && hour < to;
			})
				? 1
				: 0;
	const longestMinutes = (records: readonly StoredSession[]) =>
		Math.max(0, ...records.map((each) => Math.floor(each.activeMs / MINUTE)));
	const mostFinishes = (records: readonly StoredSession[]) => {
		const finishes = new Map<string, Set<string>>();
		for (const each of records) {
			if (!each.finished || each.documentId === null) continue;
			const of = finishes.get(each.documentId) ?? new Set<string>();
			of.add(each.id);
			finishes.set(each.documentId, of);
		}
		return Math.max(0, ...[...finishes.values()].map((of) => of.size));
	};
	const languageOf = new Map(
		documents.map((each) => [
			each.id,
			PRIMARY[each.languageOverride ?? each.language] ?? null,
		]),
	);
	// Two languages after local ticket 91: a Session on a document still in the Library is
	// read in that document's language now (the reader's choice first, und counts none). Once
	// the document is gone, the Session's recorded language stands in for it.
	const languageRead = (each: StoredSession) =>
		each.documentId !== null && languageOf.has(each.documentId)
			? languageOf.get(each.documentId)
			: (each.language ?? null);
	const languages = (records: readonly StoredSession[]) =>
		new Set(
			records
				.map(languageRead)
				.filter((each) => each !== null && each !== undefined),
		).size;

	const out = new Map<string, { goal: number; model: Model }>();
	for (const goal of [1_000, 10_000, 100_000, 1_000_000]) {
		out.set(`words-${goal}`, { goal, model: rule(words, goal) });
	}
	for (const goal of [300, 450, 600, 800]) {
		out.set(`speed-${goal}`, { goal, model: rule(speed, goal) });
	}
	for (const goal of [3, 7, 30, 100]) {
		out.set(`streak-${goal}`, { goal, model: rule(longestRun, goal) });
	}
	for (const goal of [1, 10]) {
		out.set(`finished-${goal}`, { goal, model: rule(finishedTexts, goal) });
	}
	out.set("night-owl", { goal: 1, model: rule(startedBetween(0, 4), 1) });
	out.set("early-bird", { goal: 1, model: rule(startedBetween(5, 7), 1) });
	out.set("long-haul", { goal: 60, model: rule(longestMinutes, 60) });
	out.set("second-reading", { goal: 2, model: rule(mostFinishes, 2) });
	out.set("two-languages", { goal: 2, model: rule(languages, 2) });

	const countable = drills
		.filter((each) => each.kind === "sprints" || each.kind === "chunk-width")
		.sort((a, b) => a.completedAt - b.completedAt);
	out.set("ten-drills", {
		goal: 10,
		model: {
			have: countable.length,
			...(countable.length >= 10
				? { earnedAt: countable[9]?.completedAt }
				: {}),
		},
	});
	return out;
}

// ---------------------------------------------------------------------------------------
// Generators. Few distinct values, so lines, ties and repeats come up often.
// ---------------------------------------------------------------------------------------

const BASE = Date.parse("2026-11-01T00:00:00Z");
const BASE_DAY = BASE / DAY;
const DOC_IDS = ["d1", "d2", "d3", "d4", "gone"] as const;

const sessionFields = fc.record({
	startedAt: fc.oneof(
		fc.integer({ min: 0, max: 20 * DAY }).map((ms) => BASE + ms),
		fc.integer({ min: 0, max: 20 * 24 }).map((hours) => BASE + hours * HOUR),
		fc
			.integer({ min: 1, max: 20 * 24 })
			.map((hours) => BASE + hours * HOUR - 1),
	),
	day: fc.integer({ min: 0, max: 12 }),
	activeMs: fc.oneof(
		fc.constantFrom(0, 1, 59_999, 60_000, 3_599_999, 3_600_000, 3_599_999.5),
		fc.integer({ min: 0, max: 2 * HOUR }),
	),
	wordsRead: fc.oneof(
		fc.constantFrom(0, 1, 499, 500, 999, 1_000),
		fc.integer({ min: 0, max: 3_000 }),
		fc.integer({ min: 0, max: 400_000 }),
	),
	wpm: fc.oneof(
		fc.constantFrom(299, 300, 449, 450, 599, 600, 799, 800),
		fc.integer({ min: 0, max: 1_200 }),
	),
	documentId: fc.constantFrom<string | null>(null, ...DOC_IDS),
	finished: fc.boolean(),
	// As the Library records it: a primary language, or none (an older Session, und, or text
	// that is not kept). It need not match the document's language now.
	language: fc.constantFrom(undefined, "en", "fr", "de"),
});

const sessionsArb = fc.array(sessionFields, { maxLength: 30 }).map((list) =>
	list.map(
		({ day, finished, language, ...fields }, index): StoredSession => ({
			id: `s${String(index).padStart(2, "0")}`,
			date: dateOfDay(BASE_DAY + day),
			...fields,
			...(finished ? { finished: true as const } : {}),
			...(language === undefined ? {} : { language }),
		}),
	),
);

const drillsArb = fc
	.array(
		fc.record({
			kind: fc.constantFrom(
				"benchmark",
				"sprints",
				"chunk-width",
				"flash",
				"pairs",
			),
			completedAt: fc.integer({ min: 0, max: 15 }),
		}),
		{ maxLength: 16 },
	)
	.map((list) =>
		list.map(
			(fields, index): TrainingResult => ({
				id: `t${String(index).padStart(2, "0")}`,
				scores: {},
				...fields,
			}),
		),
	);

const tag = fc.constantFrom(...Object.keys(PRIMARY));
const documentsArb = fc.tuple(
	...DOC_IDS.filter((id) => id !== "gone").map((id) =>
		fc.record({
			id: fc.constant(id),
			language: tag,
			languageOverride: fc.oneof(fc.constant(null), tag),
		}),
	),
);

const historyArb = fc.record({
	sessions: sessionsArb,
	drills: drillsArb,
	documents: documentsArb,
	offset: fc.integer({ min: -12, max: 14 }),
});

const RUNS = { numRuns: 400 };

describe("achievements always follow the amendment's table", () => {
	it("match a reference model of all 20 rules on any history", () => {
		fc.assert(
			fc.property(historyArb, ({ sessions, drills, documents, offset }) => {
				const states = build({
					sessions,
					trainingResults: drills,
					documents,
					timeZone: etcZone(offset),
				});
				const expected = referenceModel(sessions, drills, documents, offset);
				expect(states.map((each) => each.id)).toEqual([...expected.keys()]);
				for (const state of states) {
					const want = expected.get(state.id);
					if (want === undefined) throw new Error(state.id);
					const { goal, model } = want;
					expect({ id: state.id, ...state.sofar }).toMatchObject({
						id: state.id,
						have: model.have,
						goal,
					});
					expect({ id: state.id, earnedAt: state.earnedAt }).toEqual({
						id: state.id,
						earnedAt: model.earnedAt,
					});
					expect({ id: state.id, progress: state.progress }).toEqual({
						id: state.id,
						progress: model.earnedAt === undefined ? model.have / goal : 1,
					});
				}
			}),
			RUNS,
		);
	});

	it("keep progress between 0 and 1, and at 1 exactly when earned", () => {
		fc.assert(
			fc.property(historyArb, ({ sessions, drills, documents, offset }) => {
				for (const state of build({
					sessions,
					trainingResults: drills,
					documents,
					timeZone: etcZone(offset),
				})) {
					expect(state.progress).toBeGreaterThanOrEqual(0);
					expect(state.progress).toBeLessThanOrEqual(1);
					expect(state.progress === 1).toBe(state.earnedAt !== undefined);
					expect(state.sofar.have >= state.sofar.goal).toBe(
						state.earnedAt !== undefined,
					);
				}
			}),
			RUNS,
		);
	});

	it("date every unlock with the time of one of the reader's own records", () => {
		fc.assert(
			fc.property(historyArb, ({ sessions, drills, documents, offset }) => {
				const times = new Set([
					...sessions.map((each) => each.startedAt),
					...drills.map((each) => each.completedAt),
				]);
				for (const state of build({
					sessions,
					trainingResults: drills,
					documents,
					timeZone: etcZone(offset),
				})) {
					if (state.earnedAt !== undefined) {
						expect(times.has(state.earnedAt)).toBe(true);
					}
				}
			}),
			RUNS,
		);
	});

	it("never take back an achievement or move its date later when reading is added", () => {
		fc.assert(
			fc.property(
				historyArb,
				sessionsArb,
				({ sessions, drills, documents, offset }, more) => {
					const timeZone = etcZone(offset);
					const before = build({
						sessions,
						trainingResults: drills,
						documents,
						timeZone,
					});
					const extra = more.map((each) => ({ ...each, id: `x-${each.id}` }));
					const after = build({
						sessions: [...sessions, ...extra],
						trainingResults: drills,
						documents,
						timeZone,
					});
					for (const earlier of before) {
						const later = find(after, earlier.id);
						expect(later.sofar.have).toBeGreaterThanOrEqual(earlier.sofar.have);
						if (earlier.earnedAt !== undefined) {
							expect(later.earnedAt).toBeDefined();
							expect(later.earnedAt).toBeLessThanOrEqual(earlier.earnedAt);
						}
					}
				},
			),
			RUNS,
		);
	});

	it("never take back Two languages or move its date when documents leave the Library", () => {
		// Local ticket 91's acceptance criterion, for every Session, with or without a recorded
		// language. Deleting a document stamps its language now onto each of its Sessions (none
		// for und), as the Library does, and then it leaves.
		fc.assert(
			fc.property(
				historyArb,
				fc.subarray([...DOC_IDS]),
				({ sessions, drills, documents, offset }, removed) => {
					const gone = new Map<string, string | null>(
						documents
							.filter((each) => (removed as string[]).includes(each.id))
							.map((each) => [
								each.id,
								PRIMARY[each.languageOverride ?? each.language] ?? null,
							]),
					);
					const stamped = sessions.map((each): StoredSession => {
						if (each.documentId === null || !gone.has(each.documentId)) {
							return each;
						}
						const { language: _recorded, ...rest } = each;
						const language = gone.get(each.documentId);
						return language ? { ...rest, language } : rest;
					});
					const twoLanguages = (
						history: readonly StoredSession[],
						kept: History["documents"],
					) =>
						find(
							build({
								sessions: history,
								trainingResults: drills,
								documents: kept,
								timeZone: etcZone(offset),
							}),
							"two-languages",
						);
					expect(
						twoLanguages(
							stamped,
							documents.filter((each) => !gone.has(each.id)),
						),
					).toEqual(twoLanguages(sessions, documents));
				},
			),
			RUNS,
		);
	});

	it("give the same result whatever order Sessions, drills and documents arrive in", () => {
		fc.assert(
			fc.property(
				historyArb,
				fc.integer(),
				({ sessions, drills, documents, offset }, seed) => {
					const shuffle = <T>(list: readonly T[]) => {
						const copy = [...list];
						let state = seed >>> 0;
						for (let index = copy.length - 1; index > 0; index--) {
							state = (state * 1_103_515_245 + 12_345) >>> 0;
							const other = state % (index + 1);
							[copy[index], copy[other]] = [copy[other] as T, copy[index] as T];
						}
						return copy;
					};
					const timeZone = etcZone(offset);
					expect(
						build({
							sessions: shuffle(sessions),
							trainingResults: shuffle(drills),
							documents: shuffle(documents),
							timeZone,
						}),
					).toEqual(
						build({
							sessions,
							trainingResults: drills,
							documents,
							timeZone,
						}),
					);
				},
			),
			RUNS,
		);
	});

	it("let the time zone change only Night owl and Early bird", () => {
		fc.assert(
			fc.property(
				historyArb,
				fc.integer({ min: -12, max: 14 }),
				({ sessions, drills, documents, offset }, otherOffset) => {
					const clockFree = (timeZone: string) =>
						build({
							sessions,
							trainingResults: drills,
							documents,
							timeZone,
						}).filter(
							(each) => each.id !== "night-owl" && each.id !== "early-bird",
						);
					expect(clockFree(etcZone(otherOffset))).toEqual(
						clockFree(etcZone(offset)),
					);
				},
			),
			RUNS,
		);
	});

	it("count the same best Streak the Stats page shows, for any history", () => {
		// The table: Streaks are the "Longest run of days meeting the Daily Goal, as Stats
		// computes it" (owner default 1: Stats' Reading Days).
		fc.assert(
			fc.property(historyArb, ({ sessions }) => {
				const best = buildStatsView({
					sessions,
					goalChanges: [],
					today: "2026-12-31",
				}).streak.best;
				for (const goal of [3, 7, 30, 100]) {
					expect(find(build({ sessions }), `streak-${goal}`).sofar.have).toBe(
						best,
					);
				}
			}),
			RUNS,
		);
	});

	it("read only the records it is given, and leave them unchanged", () => {
		fc.assert(
			fc.property(historyArb, ({ sessions, drills, documents, offset }) => {
				const frozen = <T extends object>(list: readonly T[]) =>
					Object.freeze(list.map((each) => Object.freeze({ ...each })));
				const snapshot = JSON.stringify([sessions, drills, documents]);
				build({
					sessions: frozen(sessions),
					trainingResults: frozen(drills),
					documents: frozen(documents),
					timeZone: etcZone(offset),
				});
				expect(JSON.stringify([sessions, drills, documents])).toBe(snapshot);
			}),
			{ numRuns: 100 },
		);
	});
});

// ---------------------------------------------------------------------------------------
// Night owl (00:00 to 04:00) and Early bird (05:00 to 07:00) across DST and odd offsets.
// The amendment: "Local-time rules use the time zone passed in". Each instant is converted
// to local time by hand from the zone's published rules, cited on each group.
// ---------------------------------------------------------------------------------------

/** [UTC instant, zone, local time worked out by hand, Night owl, Early bird] */
type ClockCase = readonly [string, string, string, boolean, boolean];

const clockCases: readonly ClockCase[] = [
	// US DST 2026 (Energy Policy Act 2005: second Sunday of March, first Sunday of November,
	// at 02:00 local). EST is UTC-5, EDT is UTC-4.
	// Spring forward, 2026-03-08: 01:59:59.999 EST is followed by 03:00 EDT.
	[
		"2026-03-08T06:59:59.999Z",
		"America/New_York",
		"01:59:59.999 EST",
		true,
		false,
	],
	["2026-03-08T07:00:00.000Z", "America/New_York", "03:00 EDT", true, false],
	[
		"2026-03-08T07:59:59.999Z",
		"America/New_York",
		"03:59:59.999 EDT",
		true,
		false,
	],
	["2026-03-08T08:00:00.000Z", "America/New_York", "04:00 EDT", false, false],
	[
		"2026-03-08T08:59:59.999Z",
		"America/New_York",
		"04:59:59.999 EDT",
		false,
		false,
	],
	["2026-03-08T09:00:00.000Z", "America/New_York", "05:00 EDT", false, true],
	[
		"2026-03-08T10:59:59.999Z",
		"America/New_York",
		"06:59:59.999 EDT",
		false,
		true,
	],
	["2026-03-08T11:00:00.000Z", "America/New_York", "07:00 EDT", false, false],
	// Fall back, 2026-11-01: 01:59:59.999 EDT is followed by 01:00 EST, so 01:30 happens twice.
	["2026-11-01T05:30:00.000Z", "America/New_York", "01:30 EDT", true, false],
	["2026-11-01T06:30:00.000Z", "America/New_York", "01:30 EST", true, false],
	[
		"2026-11-01T08:59:59.999Z",
		"America/New_York",
		"03:59:59.999 EST",
		true,
		false,
	],
	["2026-11-01T09:00:00.000Z", "America/New_York", "04:00 EST", false, false],
	[
		"2026-11-01T09:59:59.999Z",
		"America/New_York",
		"04:59:59.999 EST",
		false,
		false,
	],
	["2026-11-01T10:00:00.000Z", "America/New_York", "05:00 EST", false, true],
	["2026-11-01T12:00:00.000Z", "America/New_York", "07:00 EST", false, false],
	// The day before the change, the same UTC time of day is an hour later on the wall.
	["2026-10-31T09:00:00.000Z", "America/New_York", "05:00 EDT", false, true],
	// UK summer time 2026 (EU Directive 2000/84/EC: last Sunday of March and of October, at
	// 01:00 UTC). GMT is UTC+0, BST is UTC+1.
	[
		"2026-03-29T00:59:59.999Z",
		"Europe/London",
		"00:59:59.999 GMT",
		true,
		false,
	],
	["2026-03-29T01:00:00.000Z", "Europe/London", "02:00 BST", true, false],
	[
		"2026-03-29T02:59:59.999Z",
		"Europe/London",
		"03:59:59.999 BST",
		true,
		false,
	],
	["2026-03-29T03:00:00.000Z", "Europe/London", "04:00 BST", false, false],
	[
		"2026-10-24T03:59:59.999Z",
		"Europe/London",
		"04:59:59.999 BST",
		false,
		false,
	],
	["2026-10-24T04:00:00.000Z", "Europe/London", "05:00 BST", false, true],
	[
		"2026-10-25T00:59:59.999Z",
		"Europe/London",
		"01:59:59.999 BST",
		true,
		false,
	],
	["2026-10-25T01:00:00.000Z", "Europe/London", "01:00 GMT", true, false],
	[
		"2026-10-25T04:59:59.999Z",
		"Europe/London",
		"04:59:59.999 GMT",
		false,
		false,
	],
	["2026-10-25T05:00:00.000Z", "Europe/London", "05:00 GMT", false, true],
	// Lord Howe Island: UTC+10:30, with a half-hour summer shift to UTC+11 from the first
	// Sunday of October to the first Sunday of April (IANA tz, australasia, Rule LH).
	[
		"2026-07-14T17:29:59.999Z",
		"Australia/Lord_Howe",
		"03:59:59.999 +1030",
		true,
		false,
	],
	[
		"2026-07-14T17:30:00.000Z",
		"Australia/Lord_Howe",
		"04:00 +1030",
		false,
		false,
	],
	[
		"2026-07-14T18:29:59.999Z",
		"Australia/Lord_Howe",
		"04:59:59.999 +1030",
		false,
		false,
	],
	[
		"2026-07-14T18:30:00.000Z",
		"Australia/Lord_Howe",
		"05:00 +1030",
		false,
		true,
	],
	[
		"2026-12-14T16:59:59.999Z",
		"Australia/Lord_Howe",
		"03:59:59.999 +11",
		true,
		false,
	],
	[
		"2026-12-14T17:00:00.000Z",
		"Australia/Lord_Howe",
		"04:00 +11",
		false,
		false,
	],
	// India: UTC+05:30 all year, no DST (IANA tz, asia, Zone Asia/Kolkata).
	[
		"2026-11-01T18:29:59.999Z",
		"Asia/Kolkata",
		"23:59:59.999 IST",
		false,
		false,
	],
	["2026-11-01T18:30:00.000Z", "Asia/Kolkata", "00:00 IST", true, false],
	["2026-11-02T01:29:59.999Z", "Asia/Kolkata", "06:59:59.999 IST", false, true],
	["2026-11-02T01:30:00.000Z", "Asia/Kolkata", "07:00 IST", false, false],
	// Chatham Islands in their summer: UTC+13:45 (IANA tz, australasia, Rule Chatham).
	[
		"2026-12-14T10:14:59.999Z",
		"Pacific/Chatham",
		"23:59:59.999 +1345",
		false,
		false,
	],
	["2026-12-14T10:15:00.000Z", "Pacific/Chatham", "00:00 +1345", true, false],
	[
		"2026-12-14T14:14:59.999Z",
		"Pacific/Chatham",
		"03:59:59.999 +1345",
		true,
		false,
	],
	["2026-12-14T14:15:00.000Z", "Pacific/Chatham", "04:00 +1345", false, false],
	// Newfoundland in winter: UTC-03:30 (IANA tz, northamerica, Zone America/St_Johns).
	[
		"2026-12-15T03:29:59.999Z",
		"America/St_Johns",
		"23:59:59.999 NST",
		false,
		false,
	],
	["2026-12-15T03:30:00.000Z", "America/St_Johns", "00:00 NST", true, false],
	// Kiritimati, UTC+14: the local date is a day ahead of UTC.
	[
		"2026-12-14T10:00:00.000Z",
		"Pacific/Kiritimati",
		"00:00 +14 on 12-15",
		true,
		false,
	],
	[
		"2026-12-14T15:00:00.000Z",
		"Pacific/Kiritimati",
		"05:00 +14 on 12-15",
		false,
		true,
	],
	// Niue, UTC-11: a day behind most of the world.
	["2026-12-15T11:00:00.000Z", "Pacific/Niue", "00:00 -11", true, false],
	["2026-12-15T17:59:59.999Z", "Pacific/Niue", "06:59:59.999 -11", false, true],
	// Leap day and New Year, in UTC.
	["2028-02-29T00:00:00.000Z", "UTC", "00:00 on a leap day", true, false],
	[
		"2027-01-01T06:59:59.999Z",
		"UTC",
		"06:59:59.999 on New Year's Day",
		false,
		true,
	],
];

describe("Night owl and Early bird read the wall clock of the zone passed in", () => {
	it.each(clockCases)(
		"%s in %s (%s): Night owl %s, Early bird %s",
		(instant, timeZone, _local, owl, bird) => {
			const startedAt = Date.parse(instant);
			const states = build({ sessions: [session({ startedAt })], timeZone });
			const expectState = (id: string, earned: boolean) =>
				expect(find(states, id)).toEqual({
					id,
					series: "playful",
					progress: earned ? 1 : 0,
					sofar: { have: earned ? 1 : 0, goal: 1, unit: "Sessions" },
					...(earned ? { earnedAt: startedAt } : {}),
				});
			expectState("night-owl", owl);
			expectState("early-bird", bird);
		},
	);

	it("accepts a zone name in any case, as ECMA-402 time zone names are case-insensitive", () => {
		// 2026-11-01T22:00Z is 03:30 IST (UTC+05:30) on 2026-11-02.
		const startedAt = Date.parse("2026-11-01T22:00:00Z");
		const states = build({
			sessions: [session({ startedAt })],
			timeZone: "asia/kolkata",
		});
		expect(find(states, "night-owl").earnedAt).toBe(startedAt);
	});

	it("refuses an empty or unknown time zone, even with no Sessions to read", () => {
		for (const timeZone of ["", "Not/A_Zone", "Mars/Olympus_Mons"]) {
			expect(() => build({ timeZone })).toThrow(RangeError);
		}
	});

	it("dates a Night owl at the earliest qualifying Session, not the first one found", () => {
		// UTC: 02:00 on 11-02 qualifies; 01:00 on 11-01 qualifies and is earlier.
		const later = session({ startedAt: Date.parse("2026-11-02T02:00:00Z") });
		const earlier = session({ startedAt: Date.parse("2026-11-01T01:00:00Z") });
		const noon = session({ startedAt: Date.parse("2026-10-31T12:00:00Z") });
		const states = build({ sessions: [later, noon, earlier] });
		expect(find(states, "night-owl").earnedAt).toBe(earlier.startedAt);
	});
});

// ---------------------------------------------------------------------------------------
// Lines, one under, and malformed or hostile records.
// ---------------------------------------------------------------------------------------

describe("lines and hostile records", () => {
	it("needs 500 words for speed whatever the WPM, and takes the Session's own WPM", () => {
		// The table: "One Session with at least 500 words read and a WPM at or above the goal".
		const burst = session({ wordsRead: 499, wpm: 5_000 });
		// Two Sessions that add up to 500 words do not make one Session of 500.
		const halves = [
			session({ wordsRead: 250, wpm: 900 }),
			session({ wordsRead: 250, wpm: 900 }),
		];
		const states = build({ sessions: [burst, ...halves] });
		for (const goal of [300, 450, 600, 800]) {
			expect(find(states, `speed-${goal}`)).toMatchObject({
				progress: 0,
				sofar: { have: 0, goal, unit: "wpm" },
			});
			expect(find(states, `speed-${goal}`)).not.toHaveProperty("earnedAt");
		}
		// 800 wpm over 500 words earns all four at once, dated by that one Session.
		const held = session({ wordsRead: 500, wpm: 800 });
		const all = build({ sessions: [burst, held, ...halves] });
		for (const goal of [300, 450, 600, 800]) {
			expect(find(all, `speed-${goal}`).earnedAt).toBe(held.startedAt);
		}
	});

	it("counts Long haul in one Session only, never two 30-minute Sessions", () => {
		const halves = [
			session({ activeMs: 30 * MINUTE }),
			session({ activeMs: 30 * MINUTE }),
		];
		expect(find(build({ sessions: halves }), "long-haul")).toMatchObject({
			progress: 30 / 60,
			sofar: { have: 30, goal: 60, unit: "minutes" },
		});
	});

	it("does not count a document whose language is malformed or empty", () => {
		// RFC 5646 section 2.1: subtags are separated by "-", so "en_US" is not a tag; an
		// empty string and digits-only text are not tags either.
		const documents = [
			{ id: "english", language: "en", languageOverride: null },
			{ id: "underscore", language: "en_US", languageOverride: null },
			{ id: "empty", language: "", languageOverride: null },
			{ id: "digits", language: "12", languageOverride: null },
		];
		const sessions = documents.map((each) => session({ documentId: each.id }));
		expect(find(build({ sessions, documents }), "two-languages")).toMatchObject(
			{
				sofar: { have: 1, goal: 2 },
			},
		);
	});

	it("counts case, spacing and script variants of one language once", () => {
		// RFC 5646 section 2.1.1: tags are case-insensitive. Section 2.2.1: the primary subtag
		// is the language, so zh-Hant and zh-Hans are both Chinese.
		const documents = [
			{ id: "lower", language: "en", languageOverride: null },
			{ id: "upper", language: "EN-gb", languageOverride: null },
			{ id: "spaced", language: " en ", languageOverride: null },
			{ id: "traditional", language: "zh-Hant", languageOverride: null },
			{ id: "simplified", language: "zh-Hans", languageOverride: null },
		];
		const sessions = documents.map((each) => session({ documentId: each.id }));
		expect(find(build({ sessions, documents }), "two-languages")).toMatchObject(
			{
				sofar: { have: 2, goal: 2 },
			},
		);
	});

	it("treats ISO 639-2 bibliographic and deprecated codes as the language they name", () => {
		// ISO 639-2 (Library of Congress list): "fre" (B) and "fra" (T) are both French, "fr".
		// IANA Language Subtag Registry: "iw" is deprecated, Preferred-Value "he".
		const documents = [
			{ id: "fr", language: "fr", languageOverride: null },
			{ id: "fre", language: "fre", languageOverride: null },
			{ id: "fra", language: "fra", languageOverride: null },
			{ id: "he", language: "he", languageOverride: null },
			{ id: "iw", language: "iw", languageOverride: null },
		];
		const read = (ids: readonly string[]) =>
			find(
				build({
					sessions: ids.map((documentId) => session({ documentId })),
					documents,
				}),
				"two-languages",
			).sofar.have;
		expect(read(["fr", "fre", "fra"])).toBe(1);
		expect(read(["he", "iw"])).toBe(1);
	});

	it("honours a reader's choice even when the detector found another language", () => {
		// The table: "the reader's choice wins over the detected one". Both documents were
		// detected as French; the reader said one of them is German.
		const documents = [
			{ id: "a", language: "fr", languageOverride: null },
			{ id: "b", language: "fr", languageOverride: "de" },
		];
		const first = session({ documentId: "a" });
		const second = session({ documentId: "b" });
		expect(
			find(build({ sessions: [first, second], documents }), "two-languages"),
		).toMatchObject({ progress: 1, earnedAt: second.startedAt });
		// And a reader who says the French-detected text is French keeps one language.
		const same = [
			{ id: "a", language: "fr", languageOverride: null },
			{ id: "b", language: "de", languageOverride: "fr" },
		];
		expect(
			find(
				build({ sessions: [first, second], documents: same }),
				"two-languages",
			).sofar.have,
		).toBe(1);
	});

	it("takes a reader's choice of und as no language, even over a detected one", () => {
		// The table: the reader's choice wins over the detected one, and und never counts.
		const documents = [
			{ id: "english", language: "en", languageOverride: null },
			{ id: "marked-unknown", language: "fr", languageOverride: "und" },
		];
		const sessions = documents.map((each) => session({ documentId: each.id }));
		expect(find(build({ sessions, documents }), "two-languages")).toMatchObject(
			{
				progress: 1 / 2,
				sofar: { have: 1, goal: 2 },
			},
		);
	});

	it("leaves a finished Session with no document out of Texts finished and Second reading", () => {
		const loose = [
			session({ documentId: null, finished: true }),
			session({ documentId: null, finished: true }),
		];
		const states = build({ sessions: loose });
		expect(find(states, "finished-1").sofar.have).toBe(0);
		expect(find(states, "second-reading").sofar.have).toBe(0);
	});

	it("counts chunk-width practice as the tenth drill after nine sprints", () => {
		const drill = (index: number, kind: string): TrainingResult => ({
			id: `drill-${index}`,
			kind,
			completedAt: index,
			scores: {},
		});
		// Ten benchmarks and nine drills: 9 of 10.
		const nine = [
			...Array.from({ length: 10 }, (_, index) => drill(index, "benchmark")),
			...Array.from({ length: 9 }, (_, index) => drill(100 + index, "sprints")),
		];
		expect(find(build({ trainingResults: nine }), "ten-drills")).toMatchObject({
			progress: 9 / 10,
			sofar: { have: 9, goal: 10, unit: "drills" },
		});
		const tenth = drill(200, "chunk-width");
		expect(
			find(build({ trainingResults: [...nine, tenth] }), "ten-drills").earnedAt,
		).toBe(200);
	});
});

// ---------------------------------------------------------------------------------------
// A realistic reader, worked out by hand.
// ---------------------------------------------------------------------------------------

describe("a known reader's month", () => {
	it("gives the hand-worked achievements for a realistic history", () => {
		// A reader in Europe/Paris (UTC+1 in November, CET) over five days.
		const at = (iso: string) => Date.parse(iso);
		const sessions: StoredSession[] = [
			// Day 1: 22:30 CET, 12 min, 3,000 words at 250 wpm; finishes "novel".
			session({
				id: "m1",
				documentId: "novel",
				date: "2026-11-02",
				startedAt: at("2026-11-02T21:30:00Z"),
				activeMs: 12 * MINUTE,
				wordsRead: 3_000,
				wpm: 250,
				finished: true,
			}),
			// Day 2: 02:15 CET (01:15Z), 70 min, 21,000 words at 300 wpm. Night owl and Long haul.
			session({
				id: "m2",
				documentId: "essay",
				date: "2026-11-03",
				startedAt: at("2026-11-03T01:15:00Z"),
				activeMs: 70 * MINUTE,
				wordsRead: 21_000,
				wpm: 300,
			}),
			// Day 3: 06:10 CET (05:10Z), 2 min, 480 words at 600 wpm: under the 500-word floor.
			session({
				id: "m3",
				documentId: "essay",
				date: "2026-11-04",
				startedAt: at("2026-11-04T05:10:00Z"),
				activeMs: 2 * MINUTE,
				wordsRead: 480,
				wpm: 600,
			}),
			// Day 5 (day 4 missed): 20:00 CET, finishes "novel" again at 460 wpm over 920 words.
			session({
				id: "m4",
				documentId: "novel",
				date: "2026-11-06",
				startedAt: at("2026-11-06T19:00:00Z"),
				activeMs: 2 * MINUTE,
				wordsRead: 920,
				wpm: 460,
				finished: true,
			}),
		];
		const documents = [
			{ id: "novel", language: "fr", languageOverride: null },
			{ id: "essay", language: "en", languageOverride: null },
		];
		const states = build({ sessions, documents, timeZone: "Europe/Paris" });
		const summary = Object.fromEntries(
			states.map((each) => [each.id, [each.sofar.have, each.earnedAt ?? null]]),
		);
		// Words: 3,000 after m1 (crosses 1k); 24,000 after m2 (crosses 10k); 25,400 total.
		// Speed: m1 250, m2 300 (500+ words), m3 ignored (480 words), m4 460. Best 460.
		// Streak: Reading Days 11-02, 11-03, 11-04, 11-06 (all >= 60 s): longest run 3, which
		// m3 completes. Finished: "novel" once (m1). Second reading: "novel" by m1 and m4.
		// Night owl: m2 at 02:15. Early bird: m3 at 06:10. Long haul: m2, 70 minutes.
		// Two languages: fr (m1), en (m2).
		expect(summary).toEqual({
			"words-1000": [25_400, at("2026-11-02T21:30:00Z")],
			"words-10000": [25_400, at("2026-11-03T01:15:00Z")],
			"words-100000": [25_400, null],
			"words-1000000": [25_400, null],
			"speed-300": [460, at("2026-11-03T01:15:00Z")],
			"speed-450": [460, at("2026-11-06T19:00:00Z")],
			"speed-600": [460, null],
			"speed-800": [460, null],
			"streak-3": [3, at("2026-11-04T05:10:00Z")],
			"streak-7": [3, null],
			"streak-30": [3, null],
			"streak-100": [3, null],
			"finished-1": [1, at("2026-11-02T21:30:00Z")],
			"finished-10": [1, null],
			"night-owl": [1, at("2026-11-03T01:15:00Z")],
			"early-bird": [1, at("2026-11-04T05:10:00Z")],
			"long-haul": [70, at("2026-11-03T01:15:00Z")],
			"second-reading": [2, at("2026-11-06T19:00:00Z")],
			"two-languages": [2, at("2026-11-03T01:15:00Z")],
			"ten-drills": [0, null],
		});
	});
});

// ---------------------------------------------------------------------------------------
// A long history.
// ---------------------------------------------------------------------------------------

describe("a 20,000-Session history", () => {
	it("is worked out correctly", { timeout: 30_000 }, () => {
		// One Session a day at 12:00 UTC from 1970-01-01, 60 s and 50 words each: every day
		// is a Reading Day, so the longest run is 20,000 and the total is 1,000,000 words.
		const sessions = Array.from({ length: 20_000 }, (_, day) =>
			session({
				id: `day-${String(day).padStart(5, "0")}`,
				date: dateOfDay(day),
				startedAt: day * DAY + 12 * HOUR,
				activeMs: MINUTE,
				wordsRead: 50,
				wpm: 50,
			}),
		);
		const started = performance.now();
		const states = build({ sessions: [...sessions].reverse() });
		const elapsed = performance.now() - started;
		const startOf = (day: number) => day * DAY + 12 * HOUR;
		// 1,000 words after 20 Sessions (day 19), 10,000 after 200, 100,000 after 2,000,
		// 1,000,000 after all 20,000 (day 19,999). A run of 3 days ends on day 2, and so on.
		expect(find(states, "words-1000").earnedAt).toBe(startOf(19));
		expect(find(states, "words-10000").earnedAt).toBe(startOf(199));
		expect(find(states, "words-100000").earnedAt).toBe(startOf(1_999));
		expect(find(states, "words-1000000")).toMatchObject({
			sofar: { have: 1_000_000 },
			earnedAt: startOf(19_999),
		});
		expect(find(states, "streak-3").earnedAt).toBe(startOf(2));
		expect(find(states, "streak-7").earnedAt).toBe(startOf(6));
		expect(find(states, "streak-30").earnedAt).toBe(startOf(29));
		expect(find(states, "streak-100")).toMatchObject({
			sofar: { have: 20_000 },
			earnedAt: startOf(99),
		});
		expect(find(states, "night-owl").earnedAt).toBeUndefined();
		expect(find(states, "speed-300").sofar.have).toBe(0);
		// Recorded for the report; no ceiling is set by the spec.
		console.info(`20,000-Session history: ${elapsed.toFixed(0)} ms`);
	});
});
