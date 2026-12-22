import { shiftDate } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	activityLevel,
	buildActivityCalendar,
	CALENDAR_WEEKS,
	weekStart,
} from "../src/lib/stats/calendar.ts";
import { buildStatsView } from "../src/lib/stats/view.ts";

let n = 0;
const stored = (date: string, seconds: number, wordsRead: number) => ({
	id: `c${++n}`,
	date,
	startedAt: Date.parse(`${date}T12:00:00Z`) + n,
	activeMs: seconds * 1000,
	wordsRead,
	wpm: 250,
	documentId: null,
});

const flat = (weeks: ReturnType<typeof buildActivityCalendar>) => weeks.flat();

describe("Activity Calendar weeks", () => {
	const today = "2026-11-03";

	it("starts a week on Monday", () => {
		expect(weekStart("2026-11-03")).toBe("2026-11-02");
		expect(weekStart("2026-11-01")).toBe("2026-10-26");
		expect(weekStart("2026-11-02")).toBe("2026-11-02");
	});

	it("builds 52 Monday-to-Sunday week columns ending with this week", () => {
		const calendar = buildActivityCalendar({
			sessions: [],
			goalChanges: [],
			today,
		});
		expect(calendar).toHaveLength(CALENDAR_WEEKS);
		for (const week of calendar) expect(week).toHaveLength(7);
		const days = flat(calendar);
		expect(days).toHaveLength(CALENDAR_WEEKS * 7);
		expect(days[0]?.date).toBe(shiftDate("2026-11-02", -51 * 7));
		expect(days.at(-1)?.date).toBe("2026-11-08");
		for (let i = 1; i < days.length; i++) {
			expect(days[i]?.date).toBe(shiftDate(days[i - 1]?.date ?? "", 1));
		}
		const todayCell = days.find((day) => day.date === today);
		expect(todayCell?.future).toBe(false);
		expect(
			days.filter((day) => day.date > today).every((day) => day.future),
		).toBe(true);
		expect(
			days.filter((day) => day.date <= today).every((day) => !day.future),
		).toBe(true);
	});
});

describe("Activity Calendar aggregation", () => {
	const today = "2026-11-03";

	it("sums Sessions on the same local calendar day into minutes and words", () => {
		const calendar = buildActivityCalendar({
			sessions: [
				stored("2026-11-02", 120, 100),
				stored("2026-11-02", 180, 50),
				stored("2025-01-01", 600, 999),
			],
			goalChanges: [],
			today,
		});
		const days = flat(calendar);
		const day = days.find((each) => each.date === "2026-11-02");
		expect(day).toMatchObject({
			minutes: 5,
			words: 150,
			level: 2,
			goalMet: false,
			future: false,
		});
		expect(days.find((each) => each.date === "2025-01-01")).toBeUndefined();
		expect(days.find((each) => each.date === "2026-11-01")).toMatchObject({
			minutes: 0,
			words: 0,
			level: 0,
			goalMet: false,
		});
	});

	it("uses the Daily Goal that applied on each day", () => {
		const goalChanges = [
			{ id: "g1", minutes: 10, effectiveDate: "2026-01-01", changedAt: 1 },
			{ id: "g2", minutes: 20, effectiveDate: "2026-11-03", changedAt: 2 },
		];
		const calendar = buildActivityCalendar({
			sessions: [
				stored("2026-11-02", 600, 2500),
				stored("2026-11-03", 600, 2500),
			],
			goalChanges,
			today,
		});
		const days = flat(calendar);
		expect(days.find((each) => each.date === "2026-11-02")).toMatchObject({
			minutes: 10,
			level: 2,
			goalMet: true,
		});
		expect(days.find((each) => each.date === "2026-11-03")).toMatchObject({
			minutes: 10,
			level: 2,
			goalMet: false,
		});
	});

	it("buckets a day into four ink steps by reading time alone", () => {
		const minute = 60_000;
		expect(activityLevel(0)).toBe(0);
		expect(activityLevel(1)).toBe(1);
		expect(activityLevel(5 * minute - 1)).toBe(1);
		expect(activityLevel(5 * minute)).toBe(2);
		expect(activityLevel(15 * minute - 1)).toBe(2);
		expect(activityLevel(15 * minute)).toBe(3);
		expect(activityLevel(30 * minute - 1)).toBe(3);
		expect(activityLevel(30 * minute)).toBe(4);
		expect(activityLevel(90 * minute)).toBe(4);
		// The goal that applied on the day does not change the ink step.
		expect(activityLevel(10 * minute, 10)).toBe(activityLevel(10 * minute, 60));
	});

	it("can reach the darkest ink step without meeting the Daily Goal", () => {
		const calendar = buildActivityCalendar({
			sessions: [stored("2026-11-02", 30 * 60, 7500)],
			goalChanges: [{ minutes: 60, effectiveDate: "2026-01-01", changedAt: 1 }],
			today,
		});
		const day = flat(calendar).find((each) => each.date === "2026-11-02");
		expect(day).toMatchObject({ level: 4, goalMet: false });
	});

	it("is part of the stats view", () => {
		const view = buildStatsView({
			sessions: [stored("2026-11-03", 600, 2500)],
			goalChanges: [],
			today,
		});
		expect(view.calendar).toHaveLength(CALENDAR_WEEKS);
		expect(
			view.calendar.flat().find((day) => day.date === today),
		).toMatchObject({
			minutes: 10,
			words: 2500,
			level: 2,
			goalMet: true,
		});
	});

	it("keeps goal-met days marked and empty future days at zero", () => {
		const calendar = buildActivityCalendar({
			sessions: [stored("2026-11-03", 900, 3000)],
			goalChanges: [],
			today,
		});
		const days = flat(calendar);
		expect(days.find((each) => each.date === today)).toMatchObject({
			minutes: 15,
			words: 3000,
			level: 3,
			goalMet: true,
		});
		expect(days.find((each) => each.date === "2026-11-04")).toMatchObject({
			minutes: 0,
			words: 0,
			level: 0,
			goalMet: false,
			future: true,
		});
	});
});
