import { describe, expect, it } from "vitest";
import {
	readAllPlusLineHistory,
	readPlusLineHistory,
	recordPlusLineClosed,
	recordPlusLineShown,
} from "../src/lib/promotion-storage.ts";
import { canShowPlusLine } from "../src/lib/promotions.ts";

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		},
		raw: map,
	};
}

describe("Plus line 7-day cadence storage", () => {
	it("reads empty, corrupt or blocked storage as never shown or closed", () => {
		const storage = memoryStorage();
		expect(readPlusLineHistory("listen-voices", storage)).toEqual({
			shownDay: null,
			closedDay: null,
		});
		expect(readPlusLineHistory("library-sync", undefined)).toEqual({
			shownDay: null,
			closedDay: null,
		});
		storage.setItem("speeedy.plus-line.listen-voices", "{not json");
		expect(readPlusLineHistory("listen-voices", storage)).toEqual({
			shownDay: null,
			closedDay: null,
		});
		storage.setItem(
			"speeedy.plus-line.library-sync",
			JSON.stringify({ shownDay: "bad", closedDay: 1.5 }),
		);
		expect(readPlusLineHistory("library-sync", storage)).toEqual({
			shownDay: null,
			closedDay: null,
		});
	});

	it("records the day a line was shown and enforces day 6, day 7 and clock-set-back edges", () => {
		const storage = memoryStorage();
		recordPlusLineShown("listen-voices", 10, storage);

		const history = readPlusLineHistory("listen-voices", storage);
		expect(history).toEqual({ shownDay: 10, closedDay: null });
		expect(canShowPlusLine(history, 10)).toBe(true);
		expect(canShowPlusLine(history, 11)).toBe(false);
		expect(canShowPlusLine(history, 16)).toBe(false);
		expect(canShowPlusLine(history, 17)).toBe(true);
		// Clock set back: stays hidden and does not rewind the saved day.
		expect(canShowPlusLine(history, 9)).toBe(false);
		expect(canShowPlusLine(history, 2)).toBe(false);
		recordPlusLineShown("listen-voices", 9, storage);
		expect(readPlusLineHistory("listen-voices", storage).shownDay).toBe(10);
	});

	it("records a close so the line stays hidden for the rest of the week and returns on day 7", () => {
		const storage = memoryStorage();
		recordPlusLineShown("library-sync", 10, storage);
		recordPlusLineClosed("library-sync", 10, storage);

		const history = readPlusLineHistory("library-sync", storage);
		expect(history).toEqual({ shownDay: 10, closedDay: 10 });
		expect(canShowPlusLine(history, 10)).toBe(false);
		expect(canShowPlusLine(history, 16)).toBe(false);
		expect(canShowPlusLine(history, 9)).toBe(false);
		expect(canShowPlusLine(history, 1)).toBe(false);
		expect(canShowPlusLine(history, 17)).toBe(true);

		// Showing again on day 17 starts the next 7-day window cleanly.
		recordPlusLineShown("library-sync", 17, storage);
		const next = readPlusLineHistory("library-sync", storage);
		expect(next).toEqual({ shownDay: 17, closedDay: 10 });
		expect(canShowPlusLine(next, 17)).toBe(true);
		expect(canShowPlusLine(next, 23)).toBe(false);
		expect(canShowPlusLine(next, 24)).toBe(true);
		// A clock set back cannot rewind closedDay either.
		recordPlusLineClosed("library-sync", 5, storage);
		expect(readPlusLineHistory("library-sync", storage).closedDay).toBe(10);
	});

	it("keeps each line's storage separate and preserves shownDay when closed on a later day", () => {
		const storage = memoryStorage();
		recordPlusLineClosed("listen-voices", 20, storage);
		expect(readAllPlusLineHistory(storage)).toEqual({
			"listen-voices": { shownDay: 20, closedDay: 20 },
			"library-sync": { shownDay: null, closedDay: null },
		});

		// Tab left open across midnight: closing on day 21 keeps shownDay 20 and records closedDay 21.
		recordPlusLineClosed("listen-voices", 21, storage);
		expect(readPlusLineHistory("listen-voices", storage)).toEqual({
			shownDay: 20,
			closedDay: 21,
		});
	});
});
