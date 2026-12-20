import {
	type DaySummary,
	dailySummaries,
	type GoalChange,
	shiftDate,
} from "@speeedy/engine";
import type { StoredSession } from "#lib/library/store.ts";

/** How many week columns the Activity Calendar shows. */
export const CALENDAR_WEEKS = 52;
/** How many days a calendar column holds: Monday through Sunday. */
export const DAYS_PER_WEEK = 7;

export type ActivityLevel = 0 | 1 | 2 | 3 | 4;

export type ActivityDay = {
	/** The local calendar day, `YYYY-MM-DD`. */
	date: string;
	/** Whole minutes of active reading on the day. */
	minutes: number;
	words: number;
	/** Four ink steps above an empty day: 0 is no reading, 4 reaches the Daily Goal. */
	level: ActivityLevel;
	/** Whether the day's active reading met the Daily Goal that applied to it. */
	goalMet: boolean;
	/** Days after today in the current week, drawn as empty cells. */
	future: boolean;
};

export type ActivityWeek = ActivityDay[];

/** The Monday of the week that holds `date`. Dates are calendar days, not instants. */
export function weekStart(date: string): string {
	const [year, month, day] = date.split("-").map(Number) as [
		number,
		number,
		number,
	];
	const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
	return shiftDate(date, -((weekday + 6) % 7));
}

/**
 * How dark a day's cell is: 0 for no reading, then four steps up to the Daily Goal.
 * The goal that applied on that day anchors the steps, so a busy day still fills its cell.
 */
export function activityLevel(
	activeMs: number,
	goalMinutes: number,
): ActivityLevel {
	if (activeMs <= 0) return 0;
	const goalMs = Math.max(goalMinutes, 1) * 60_000;
	const share = activeMs / goalMs;
	if (share < 0.25) return 1;
	if (share < 0.5) return 2;
	if (share < 1) return 3;
	return 4;
}

function activityDay(summary: DaySummary, today: string): ActivityDay {
	return {
		date: summary.date,
		minutes: summary.minutes,
		words: summary.wordsRead,
		level: activityLevel(summary.activeMs, summary.goalMinutes),
		goalMet: summary.goalMet,
		future: summary.date > today,
	};
}

/**
 * The last `weeks` weeks of reading, as week columns of Monday-through-Sunday days, oldest
 * first. Sessions are summed on their local calendar day (`date` is the reader's local day,
 * recorded when the Session started), and each day is compared with the Daily Goal that
 * applied on it. The last column is the week holding `today`; days after `today` are marked
 * `future` so the grid keeps its shape without inventing reading time.
 */
export function buildActivityCalendar({
	sessions,
	goalChanges,
	today,
	weeks = CALENDAR_WEEKS,
}: {
	sessions: readonly StoredSession[];
	goalChanges: readonly GoalChange[];
	today: string;
	weeks?: number;
}): ActivityWeek[] {
	const currentWeek = weekStart(today);
	const start = shiftDate(currentWeek, -(weeks - 1) * DAYS_PER_WEEK);
	const end = shiftDate(currentWeek, DAYS_PER_WEEK - 1);
	const summaries = dailySummaries(sessions, goalChanges, start, end);
	const byDate = new Map(summaries.map((summary) => [summary.date, summary]));
	const calendar: ActivityWeek[] = [];
	for (let week = 0; week < weeks; week++) {
		const days: ActivityDay[] = [];
		for (let day = 0; day < DAYS_PER_WEEK; day++) {
			const date = shiftDate(start, week * DAYS_PER_WEEK + day);
			const summary = byDate.get(date);
			days.push(
				summary
					? activityDay(summary, today)
					: {
							date,
							minutes: 0,
							words: 0,
							level: 0,
							goalMet: false,
							future: date > today,
						},
			);
		}
		calendar.push(days);
	}
	return calendar;
}
