import { describe, expect, it } from "vitest";
import {
	isTextSpeed,
	isTextSpeedPair,
	isTextSpeedTime,
	speedTimeAt,
	WPM_MAX,
	WPM_MIN,
} from "../src/index";

// One range for the app, the backup file and the Worker (ticket 143).

describe("a Text Speed", () => {
	it("is a whole number of words per minute in the reader's range", () => {
		expect([WPM_MIN, WPM_MAX]).toEqual([50, 1600]);
		for (const wpm of [50, 99, 100, 250, 1600])
			expect(isTextSpeed(wpm)).toBe(true);
		for (const wpm of [
			49,
			1601,
			300.5,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			"300",
			null,
			undefined,
		])
			expect(isTextSpeed(wpm), String(wpm)).toBe(false);
	});

	it("changes at a whole time after the epoch, never 0", () => {
		for (const at of [1, 1_700_000_000_000, 8.64e15])
			expect(isTextSpeedTime(at)).toBe(true);
		for (const at of [
			0,
			-1,
			1.5,
			8.64e15 + 1,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			"5",
			null,
		])
			expect(isTextSpeedTime(at), String(at)).toBe(false);
	});
});

describe("the two fields of a record", () => {
	it("are both left out, or a speed or none with its time", () => {
		expect(isTextSpeedPair(undefined, undefined)).toBe(true);
		expect(isTextSpeedPair(450, 5_000)).toBe(true);
		// Cleared: the text follows the Usual Speed again, and that change has a time.
		expect(isTextSpeedPair(null, 5_000)).toBe(true);
	});

	it("are damage when one is there without the other", () => {
		expect(isTextSpeedPair(450, undefined)).toBe(false);
		expect(isTextSpeedPair(null, undefined)).toBe(false);
		expect(isTextSpeedPair(undefined, 5_000)).toBe(false);
	});

	it("are damage when either is out of range", () => {
		expect(isTextSpeedPair(49, 5_000)).toBe(false);
		expect(isTextSpeedPair(450, 0)).toBe(false);
		expect(isTextSpeedPair(null, 0)).toBe(false);
		expect(isTextSpeedPair(450, -1)).toBe(false);
	});
});

describe("a speed time and the clock", () => {
	it("stamps a whole millisecond the account takes, whatever the clock reads", () => {
		expect(speedTimeAt(1_700_000_000_000)).toBe(1_700_000_000_000);
		expect(speedTimeAt(1234.567)).toBe(1234);
		for (const now of [0, -5, -1e12, 0.5, 1e-9, Number.NaN])
			expect(speedTimeAt(now), String(now)).toBe(1);
		for (const now of [8.64e15, 8.64e15 + 1, 1e300, Number.POSITIVE_INFINITY])
			expect(speedTimeAt(now), String(now)).toBe(8.64e15);
		for (const now of [-1, 0.5, 1234.567, 8.64e15 + 1, 1e300])
			expect(speedTimeAt(now)).toSatisfy(isTextSpeedTime);
	});
});
