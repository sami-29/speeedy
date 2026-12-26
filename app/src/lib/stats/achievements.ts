/**
 * The 20 achievements, worked out afresh from what the Library holds, so they are the same
 * on any device and after any restore. Nothing here is stored.
 */

import { type GoalChange, streaks } from "@speeedy/engine";
import {
	type DocumentMeta,
	languageReadIn,
	type StoredSession,
	type TrainingResult,
} from "#lib/library/store.ts";
import type { DrillKind } from "#lib/training/drills/pacing.ts";

export type AchievementState = {
	id: string;
	series: "words" | "speed" | "streak" | "finished" | "playful";
	/** How far along, 0 to 1. 1 only once earned. */
	progress: number;
	/** `have` is not capped: it keeps counting past `goal`. */
	sofar: { have: number; goal: number; unit: string };
	/** When the record that crossed the line began (a Session) or was completed (a drill). */
	earnedAt?: number;
};

export type AchievementHistory = {
	sessions: readonly StoredSession[];
	trainingResults: readonly TrainingResult[];
	/**
	 * The documents still in the Library: only their languages are read. A Session on one of
	 * them counts its language now, not the one the Session recorded.
	 */
	documents: readonly Pick<
		DocumentMeta,
		"id" | "language" | "languageOverride"
	>[];
	/**
	 * The Daily Goal history. No rule reads it today: Streaks are the ones Stats shows, and
	 * those count Reading Days whatever the goal was.
	 */
	goalChanges: readonly GoalChange[];
	/** The IANA time zone Night owl and Early bird read the clock in: the device's. */
	timeZone: string;
};

const WORD_GOALS = [1_000, 10_000, 100_000, 1_000_000];
const SPEED_GOALS = [300, 450, 600, 800];
const STREAK_GOALS = [3, 7, 30, 100];
const FINISHED_GOALS = [1, 10];

/** A Session this short says nothing about a speed that can be held. */
const SPEED_MIN_WORDS = 500;
const LONG_HAUL_MINUTES = 60;
const DRILL_GOAL = 10;
const DRILL_KINDS: readonly string[] = [
	"sprints",
	"chunk-width",
] satisfies DrillKind[];

/** A running value, read after the record dated `at`. */
type Step = { at: number; have: number };

/** Where a goal stands: the value now, and when it was first reached. */
type Standing = { have: number; earnedAt: number | undefined };

/** Reads `measure` after each record in turn. It must never fall. */
function climb<T>(
	records: readonly T[],
	at: (record: T) => number,
	measure: (record: T) => number,
): Step[] {
	return records.map((record) => ({ at: at(record), have: measure(record) }));
}

function standing(steps: readonly Step[], goal: number): Standing {
	return {
		have: steps.at(-1)?.have ?? 0,
		earnedAt: steps.find((step) => step.have >= goal)?.at,
	};
}

function achievement(
	id: string,
	series: AchievementState["series"],
	unit: string,
	goal: number,
	{ have, earnedAt }: Standing,
): AchievementState {
	const sofar = { have, goal, unit };
	return earnedAt === undefined
		? { id, series, progress: have / goal, sofar }
		: { id, series, progress: 1, sofar, earnedAt };
}

/** Oldest first. Records of one instant go by ID, as the Library reads them back. */
function inOrder<T extends { id: string }>(
	records: readonly T[],
	at: (record: T) => number,
): T[] {
	return [...records].sort(
		(a, b) => at(a) - at(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
	);
}

const began = (session: StoredSession) => session.startedAt;
const completed = (result: TrainingResult) => result.completedAt;

/**
 * The best Streak, as Stats counts it, and the start of the Session that first took it to
 * `goal`. A Session's date is the one its device was on, so dates can fall out of step with
 * start times: the Streak is worked out over the Sessions there were at each point.
 */
function streakStanding(
	ordered: readonly StoredSession[],
	goal: number,
): Standing {
	// `best` is the longest run there has been, so the day passed as today does not matter.
	const bestAfter = (count: number) =>
		streaks(ordered.slice(0, count), "1970-01-01").best;
	const have = bestAfter(ordered.length);
	if (have < goal) return { have, earnedAt: undefined };
	// Reading only ever adds to a day, so the best never falls as Sessions are added.
	let low = 1;
	let high = ordered.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (bestAfter(middle) >= goal) high = middle;
		else low = middle + 1;
	}
	return { have, earnedAt: ordered[low - 1]?.startedAt };
}

/** The hour of the day, 0 to 23, in `timeZone`; undefined for a time no calendar holds. */
function hourIn(timeZone: string): (epochMs: number) => number | undefined {
	const clock = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hour: "2-digit",
		hourCycle: "h23",
	});
	return (epochMs) => {
		if (Number.isNaN(new Date(epochMs).getTime())) return undefined;
		const hour = clock
			.formatToParts(epochMs)
			.find((part) => part.type === "hour");
		return hour ? Number(hour.value) : undefined;
	};
}

/**
 * Every achievement, in a fixed order, with how far along it is and, once earned, when.
 * The order the records arrive in does not matter. Throws `RangeError` for a time zone
 * this browser does not know.
 */
export function buildAchievements({
	sessions,
	trainingResults,
	documents,
	timeZone,
}: AchievementHistory): AchievementState[] {
	const ordered = inOrder(sessions, began);

	let words = 0;
	const wordsRead = climb(ordered, began, (session) => {
		words += session.wordsRead;
		return words;
	});

	let fastest = 0;
	const speed = climb(ordered, began, (session) => {
		if (session.wordsRead >= SPEED_MIN_WORDS) {
			fastest = Math.max(fastest, session.wpm);
		}
		return fastest;
	});

	// A text keeps counting after it leaves the Library; text that was never kept has no ID.
	const finishedTexts = new Set<string>();
	const finished = climb(ordered, began, (session) => {
		if (session.finished && session.documentId !== null) {
			finishedTexts.add(session.documentId);
		}
		return finishedTexts.size;
	});

	const finishes = new Map<string, Set<string>>();
	let mostFinishes = 0;
	const secondReading = climb(ordered, began, (session) => {
		if (session.finished && session.documentId !== null) {
			const of = finishes.get(session.documentId) ?? new Set();
			finishes.set(session.documentId, of.add(session.id));
			mostFinishes = Math.max(mostFinishes, of.size);
		}
		return mostFinishes;
	});

	// `en-GB` and `en` are one language, and `und` is none.
	const languageOf = new Map(
		documents.map((each) => [each.id, languageReadIn(each)]),
	);
	// A document still in the Library speaks for its Sessions, so correcting its language
	// counts at once. Once it is gone, the language its Sessions recorded stands in for it:
	// deleting it stamped its language then onto each of them, so it takes nothing back.
	const languagesRead = new Set<string>();
	const languages = climb(ordered, began, (session) => {
		const kept =
			session.documentId === null
				? undefined
				: languageOf.get(session.documentId);
		const language = kept === undefined ? session.language : kept;
		if (language) languagesRead.add(language);
		return languagesRead.size;
	});

	const hourOf = hourIn(timeZone);
	const startedBetween = (from: number, to: number) => {
		let seen = 0;
		return climb(ordered, began, (session) => {
			const hour = hourOf(session.startedAt);
			if (hour !== undefined && hour >= from && hour < to) seen = 1;
			return seen;
		});
	};

	// Whole minutes, counted from whole milliseconds so nothing rounds up to the hour.
	let longest = 0;
	const longHaul = climb(ordered, began, (session) => {
		longest = Math.max(
			longest,
			Math.floor(Math.floor(session.activeMs) / 60_000),
		);
		return longest;
	});

	let drilled = 0;
	const drills = climb(
		inOrder(
			trainingResults.filter((each) => DRILL_KINDS.includes(each.kind)),
			completed,
		),
		completed,
		() => {
			drilled += 1;
			return drilled;
		},
	);

	return [
		...WORD_GOALS.map((goal) =>
			achievement(
				`words-${goal}`,
				"words",
				"words",
				goal,
				standing(wordsRead, goal),
			),
		),
		...SPEED_GOALS.map((goal) =>
			achievement(`speed-${goal}`, "speed", "wpm", goal, standing(speed, goal)),
		),
		...STREAK_GOALS.map((goal) =>
			achievement(
				`streak-${goal}`,
				"streak",
				"days",
				goal,
				streakStanding(ordered, goal),
			),
		),
		...FINISHED_GOALS.map((goal) =>
			achievement(
				`finished-${goal}`,
				"finished",
				"texts",
				goal,
				standing(finished, goal),
			),
		),
		achievement(
			"night-owl",
			"playful",
			"Sessions",
			1,
			standing(startedBetween(0, 4), 1),
		),
		achievement(
			"early-bird",
			"playful",
			"Sessions",
			1,
			standing(startedBetween(5, 7), 1),
		),
		achievement(
			"long-haul",
			"playful",
			"minutes",
			LONG_HAUL_MINUTES,
			standing(longHaul, LONG_HAUL_MINUTES),
		),
		achievement(
			"second-reading",
			"playful",
			"finishes",
			2,
			standing(secondReading, 2),
		),
		achievement(
			"two-languages",
			"playful",
			"languages",
			2,
			standing(languages, 2),
		),
		achievement(
			"ten-drills",
			"playful",
			"drills",
			DRILL_GOAL,
			standing(drills, DRILL_GOAL),
		),
	];
}
