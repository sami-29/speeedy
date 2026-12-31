import { describe, expect, it } from "vitest";
import { chooseSupport, type HousePromotion } from "../src/lib/promotions.ts";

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
