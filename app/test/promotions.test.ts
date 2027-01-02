import { describe, expect, it } from "vitest";
import {
	canShowPlusLine,
	chooseSupport,
	type HousePromotion,
	localDayNumber,
} from "../src/lib/promotions.ts";

const first: HousePromotion = {
	id: "a",
	name: "A",
	text: "First",
	link: "https://a.example",
};
const second = { ...first, id: "b", name: "B" };
const session = {
	surface: "web",
	place: "session",
	plus: false,
	optedIn: false,
	tipDismissed: false,
	dismissed: [],
	promotions: [first, second],
	day: 0,
} as const;
const page = { ...session, place: "page" } as const;

describe("what to show after reading and on the Library and Stats pages", () => {
	it("waits for a known plan and stays out of Android, even with opt-in", () => {
		for (const state of [session, page]) {
			expect(chooseSupport({ ...state, plus: null, optedIn: true })).toBeNull();
			expect(chooseSupport({ ...state, surface: "twa" })).toBeNull();
			expect(
				chooseSupport({ ...state, surface: "twa", plus: true, optedIn: true }),
			).toBeNull();
		}
	});

	it("offers support first only at session end and respects the old dismissal", () => {
		expect(chooseSupport(session)).toBe("tip");
		expect(chooseSupport(page)).toBe(first);
		expect(chooseSupport({ ...session, tipDismissed: true })).toBe(first);
	});

	it("hides both for Plus, with opt-in for promotions alone", () => {
		for (const state of [session, page]) {
			expect(chooseSupport({ ...state, plus: true })).toBeNull();
			expect(chooseSupport({ ...state, plus: true, optedIn: true })).toBe(
				first,
			);
		}
	});

	it("gives each project a day in turn, and every day to the last one left", () => {
		expect(chooseSupport({ ...page, day: 1 })).toBe(second);
		expect(chooseSupport({ ...page, day: 2 })).toBe(first);
		for (const day of [0, 1])
			expect(chooseSupport({ ...page, day, dismissed: ["b"] })).toBe(first);
	});

	it("skips dismissed ids and runs out quietly", () => {
		for (const state of [page, { ...session, tipDismissed: true }]) {
			expect(chooseSupport({ ...state, dismissed: ["a"] })).toBe(second);
			expect(chooseSupport({ ...state, dismissed: ["b", "a"] })).toBeNull();
			expect(chooseSupport({ ...state, promotions: [] })).toBeNull();
		}
		expect(chooseSupport({ ...session, promotions: [] })).toBe("tip");
	});
});

describe("the two quiet Plus lines", () => {
	it("shows the Listen line after a finished Listen Session in place of the tip and House Promotions", () => {
		expect(chooseSupport({ ...session, listen: true })).toEqual({
			kind: "plus-line",
			line: "listen-voices",
		});
		expect(
			chooseSupport({ ...session, listen: true, tipDismissed: true }),
		).toEqual({
			kind: "plus-line",
			line: "listen-voices",
		});
		expect(chooseSupport({ ...session, listen: false })).toBe("tip");
		expect(chooseSupport({ ...page, listen: true })).toBe(first);
	});

	it("shows the Library Sync line once at least two texts have been read from", () => {
		expect(chooseSupport({ ...page, readTexts: 0 })).toBe(first);
		expect(chooseSupport({ ...page, readTexts: 1 })).toBe(first);
		expect(chooseSupport({ ...page, readTexts: 2 })).toEqual({
			kind: "plus-line",
			line: "library-sync",
		});
		expect(chooseSupport({ ...page, readTexts: 5, promotions: [] })).toEqual({
			kind: "plus-line",
			line: "library-sync",
		});
		expect(chooseSupport({ ...session, readTexts: 2 })).toBe("tip");
	});

	it("never shows either Plus line to Plus, before the plan is known, or in Android", () => {
		for (const state of [
			{ ...session, listen: true },
			{ ...page, readTexts: 2 },
		]) {
			expect(chooseSupport({ ...state, plus: true })).toBeNull();
			expect(chooseSupport({ ...state, plus: true, optedIn: true })).toBe(
				first,
			);
			expect(chooseSupport({ ...state, plus: null })).toBeNull();
			expect(chooseSupport({ ...state, surface: "twa" })).toBeNull();
		}
	});

	it("shows each line on at most one day in seven, with day 6, day 7 and clock-set-back edges", () => {
		const shownOn10 = {
			"listen-voices": { shownDay: 10, closedDay: null },
		};
		// Same day, not closed: still that one day in seven.
		expect(
			chooseSupport({
				...session,
				listen: true,
				day: 10,
				plusLineHistory: shownOn10,
			}),
		).toEqual({ kind: "plus-line", line: "listen-voices" });

		// Days 1..6 after showing: hidden, falls back to tip (or House Promotion).
		for (const day of [11, 12, 15, 16]) {
			expect(
				chooseSupport({
					...session,
					listen: true,
					day,
					plusLineHistory: shownOn10,
				}),
			).toBe("tip");
			expect(
				chooseSupport({
					...session,
					listen: true,
					tipDismissed: true,
					day,
					plusLineHistory: shownOn10,
				}),
			).toBe(day % 2 === 0 ? first : second);
		}

		// Day 7: eligible again.
		expect(
			chooseSupport({
				...session,
				listen: true,
				day: 17,
				plusLineHistory: shownOn10,
			}),
		).toEqual({ kind: "plus-line", line: "listen-voices" });

		// Clock set back (1 day or more than a week): stays hidden, never nags.
		for (const day of [9, 2, 0]) {
			expect(
				chooseSupport({
					...session,
					listen: true,
					day,
					plusLineHistory: shownOn10,
				}),
			).toBe("tip");
		}
	});

	it("hides a closed line for the rest of the week (including same day, day 6, clock set back) and returns on day 7", () => {
		const closedOn10 = {
			"library-sync": { shownDay: 10, closedDay: 10 },
		};
		// Closed today, days 1..6, and clock set back: hidden, falls back to House Promotion.
		for (const day of [10, 11, 16, 9, 1]) {
			expect(
				chooseSupport({
					...page,
					readTexts: 2,
					day,
					plusLineHistory: closedOn10,
				}),
			).toBe(day % 2 === 0 ? first : second);
		}

		// Day 7: returns.
		expect(
			chooseSupport({
				...page,
				readTexts: 2,
				day: 17,
				plusLineHistory: closedOn10,
			}),
		).toEqual({ kind: "plus-line", line: "library-sync" });
	});

	it("keeps the two lines' 7-day cooldowns independent of each other", () => {
		const onlyListenClosed = {
			"listen-voices": { shownDay: 10, closedDay: 10 },
		};
		expect(
			chooseSupport({
				...page,
				readTexts: 2,
				day: 10,
				plusLineHistory: onlyListenClosed,
			}),
		).toEqual({ kind: "plus-line", line: "library-sync" });

		const onlyLibraryClosed = {
			"library-sync": { shownDay: 10, closedDay: 10 },
		};
		expect(
			chooseSupport({
				...session,
				listen: true,
				day: 10,
				plusLineHistory: onlyLibraryClosed,
			}),
		).toEqual({ kind: "plus-line", line: "listen-voices" });
	});

	it("counts local calendar days rather than UTC epoch days across time zones and DST", () => {
		// America/New_York (UTC-5): Monday 20:00 local and Tuesday 10:00 local share a UTC day
		// (Tuesday), so UTC math would show the line on two consecutive local days.
		const nyMondayEvening = localDayNumber(
			Date.parse("2027-01-05T01:00:00Z"),
			"America/New_York",
		);
		const nyTuesdayMorning = localDayNumber(
			Date.parse("2027-01-05T15:00:00Z"),
			"America/New_York",
		);
		expect(nyTuesdayMorning - nyMondayEvening).toBe(1);
		expect(
			canShowPlusLine(
				{ shownDay: nyMondayEvening, closedDay: null },
				nyTuesdayMorning,
			),
		).toBe(false);

		// Asia/Tokyo (UTC+9): 08:00 and 09:00 local straddle UTC midnight but stay on one local day.
		const tokyoEight = localDayNumber(
			Date.parse("2027-01-04T23:00:00Z"),
			"Asia/Tokyo",
		);
		const tokyoNine = localDayNumber(
			Date.parse("2027-01-05T00:00:00Z"),
			"Asia/Tokyo",
		);
		expect(tokyoNine).toBe(tokyoEight);
		expect(
			canShowPlusLine({ shownDay: tokyoEight, closedDay: null }, tokyoNine),
		).toBe(true);

		// DST transitions: a 23-hour spring-forward day and 25-hour fall-back day each count as 1 day.
		const springStart = localDayNumber(
			Date.parse("2026-03-08T05:00:00Z"),
			"America/New_York",
		);
		const springEnd = localDayNumber(
			Date.parse("2026-03-09T03:59:59Z"),
			"America/New_York",
		);
		const springNext = localDayNumber(
			Date.parse("2026-03-09T04:00:00Z"),
			"America/New_York",
		);
		expect(springEnd).toBe(springStart);
		expect(springNext - springStart).toBe(1);

		const fallStart = localDayNumber(
			Date.parse("2026-11-01T04:00:00Z"),
			"America/New_York",
		);
		const fallEnd = localDayNumber(
			Date.parse("2026-11-02T04:59:59Z"),
			"America/New_York",
		);
		const fallNext = localDayNumber(
			Date.parse("2026-11-02T05:00:00Z"),
			"America/New_York",
		);
		expect(fallEnd).toBe(fallStart);
		expect(fallNext - fallStart).toBe(1);

		// 6 local days later is still hidden; 7 local days later is eligible again.
		const daySix = localDayNumber(
			Date.parse("2027-01-11T01:00:00Z"),
			"America/New_York",
		);
		const daySeven = localDayNumber(
			Date.parse("2027-01-12T01:00:00Z"),
			"America/New_York",
		);
		expect(daySix - nyMondayEvening).toBe(6);
		expect(daySeven - nyMondayEvening).toBe(7);
		expect(
			canShowPlusLine({ shownDay: nyMondayEvening, closedDay: null }, daySix),
		).toBe(false);
		expect(
			canShowPlusLine({ shownDay: nyMondayEvening, closedDay: null }, daySeven),
		).toBe(true);
	});
});
