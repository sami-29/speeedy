import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	applyPush,
	mergeDocument,
	type Push,
	type SyncDocument,
	textSpeedFields,
} from "../src/index.ts";
import { server, serverDoc } from "./fixtures.ts";

// Adversarial attacks on a text's own speed (ticket 143, gate:adversarial). Expected values come
// from the ticket and the spec: the later change wins in either order, two copies of one text
// merge the same way whichever order they meet in, and a copy without the fields (an app from
// before Text Speeds) never had a speed and never beats one.

const push = (documents: SyncDocument[]): Push => ({
	documents,
	uploads: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
});

const permutations = <T>(items: T[]): T[][] =>
	items.length <= 1
		? [items]
		: items.flatMap((each, at) =>
				permutations([...items.slice(0, at), ...items.slice(at + 1)]).map(
					(rest) => [each, ...rest],
				),
			);

type Copy = { wpm: number | null; at: number } | undefined;

const copyOf = (speed: Copy) =>
	serverDoc(
		"a",
		speed === undefined ? {} : { wpm: speed.wpm, wpmChangedAt: speed.at },
	);

// Few distinct times so that ties are the usual case, not the rare one.
const speedArb = fc.option(
	fc.record({
		wpm: fc.constantFrom<number | null>(null, 100, 300, 450, 1000, 1600),
		at: fc.integer({ min: 1, max: 3 }),
	}),
	{ nil: undefined },
);

describe("three copies of one text, every order", () => {
	it("merge to one record whatever the order and grouping (property)", () => {
		fc.assert(
			fc.property(speedArb, speedArb, speedArb, (x, y, z) => {
				const copies = [copyOf(x), copyOf(y), copyOf(z)];
				const results = permutations(copies).map((order) =>
					JSON.stringify(
						order
							.slice(1)
							.reduce(
								(all, each) => mergeDocument(all, each),
								order[0] as SyncDocument,
							),
					),
				);
				expect(new Set(results).size).toBe(1);
				// Grouping: (a+b)+c equals a+(b+c).
				const [a, b, c] = copies as [SyncDocument, SyncDocument, SyncDocument];
				expect(mergeDocument(mergeDocument(a, b), c)).toEqual(
					mergeDocument(a, mergeDocument(b, c)),
				);
				// Idempotent: merging a result with any of its parts changes nothing.
				const all = mergeDocument(mergeDocument(a, b), c);
				for (const part of copies)
					expect(mergeDocument(all, part)).toEqual(all);
			}),
			{ numRuns: 500 },
		);
	});

	it("keeps a time that was set, from the copies that had one (property)", () => {
		fc.assert(
			fc.property(speedArb, speedArb, speedArb, (x, y, z) => {
				const given = [x, y, z].filter((each) => each !== undefined);
				const merged = [x, y, z]
					.map(copyOf)
					.reduce((all, each) => mergeDocument(all, each));
				if (given.length === 0) {
					expect("wpm" in merged || "wpmChangedAt" in merged).toBe(false);
					return;
				}
				// Hand calculation: the winning time is the greatest time any copy has.
				const latest = Math.max(...given.map((each) => each.at));
				expect(merged.wpmChangedAt).toBe(latest);
				// The winning speed is one of the speeds set at that time.
				const atLatest = given
					.filter((each) => each.at === latest)
					.map((each) => each.wpm);
				expect(atLatest).toContain(merged.wpm ?? null);
			}),
			{ numRuns: 500 },
		);
	});

	it("takes every order of three pushes to the same server copy, with equal times", () => {
		const phone = serverDoc("a", { wpm: 300, wpmChangedAt: 5_000 });
		const laptop = serverDoc("a", { wpm: 600, wpmChangedAt: 5_000 });
		const tablet = serverDoc("a", { wpm: null, wpmChangedAt: 5_000 });
		const finals = permutations([phone, laptop, tablet]).map((order) => {
			let state = server({ documents: [serverDoc("a")] });
			for (const each of order) state = applyPush(state, push([each])).server;
			return JSON.stringify(state.documents);
		});
		expect(new Set(finals).size).toBe(1);
	});

	it("takes the same final copy whether the pushes come one by one or all in one", () => {
		const copies = [
			serverDoc("a", { wpm: 300, wpmChangedAt: 5_000 }),
			serverDoc("a", { wpm: 600, wpmChangedAt: 5_000 }),
			serverDoc("a", { wpm: 450, wpmChangedAt: 4_000 }),
		];
		let one = server({ documents: [serverDoc("a")] });
		for (const each of copies) one = applyPush(one, push([each])).server;
		const together = applyPush(
			server({ documents: [serverDoc("a")] }),
			push(copies),
		).server;
		expect(together.documents).toEqual(one.documents);
	});

	it("sets, clears and sets again: the last change in time wins in every order", () => {
		const set = serverDoc("a", { wpm: 450, wpmChangedAt: 1_000 });
		const cleared = serverDoc("a", { wpm: null, wpmChangedAt: 2_000 });
		const setAgain = serverDoc("a", { wpm: 600, wpmChangedAt: 3_000 });
		for (const order of permutations([set, cleared, setAgain])) {
			const merged = order.reduce((all, each) => mergeDocument(all, each));
			expect(
				merged,
				order.map((each) => each.wpmChangedAt).join(),
			).toMatchObject({
				wpm: 600,
				wpmChangedAt: 3_000,
			});
		}
		// Cleared last: the text follows the Usual Speed again, with that clear's time kept so
		// that an older set cannot come back.
		const clearedLast = serverDoc("a", { wpm: null, wpmChangedAt: 4_000 });
		for (const order of permutations([set, setAgain, clearedLast])) {
			const merged = order.reduce((all, each) => mergeDocument(all, each));
			expect(merged).toMatchObject({ wpm: null, wpmChangedAt: 4_000 });
		}
	});

	it("keeps a clear against a copy from an app that never knew the fields", () => {
		const cleared = serverDoc("a", { wpm: null, wpmChangedAt: 2_000 });
		const older = serverDoc("a", { title: "Renamed", titleChangedAt: 9_000 });
		for (const [x, y] of [
			[cleared, older],
			[older, cleared],
		] as const) {
			expect(mergeDocument(x, y)).toMatchObject({
				title: "Renamed",
				wpm: null,
				wpmChangedAt: 2_000,
			});
		}
	});
});

describe("the fields a record carries", () => {
	it("leave both out for a missing time, a time of 0 or a negative one, whatever the speed", () => {
		for (const at of [undefined, 0, -1, -1e15]) {
			for (const wpm of [undefined, null, 300]) {
				expect(textSpeedFields(wpm, at), `${wpm} @ ${at}`).toEqual({});
			}
		}
	});

	it("carry both for the smallest and the largest time, and a clear is a null", () => {
		expect(textSpeedFields(300, 1)).toEqual({ wpm: 300, wpmChangedAt: 1 });
		expect(textSpeedFields(undefined, 5)).toEqual({
			wpm: null,
			wpmChangedAt: 5,
		});
		expect(textSpeedFields(null, 8.64e15)).toEqual({
			wpm: null,
			wpmChangedAt: 8.64e15,
		});
	});

	it("never turn a clear into a set or the other way round when two copies merge at the largest time", () => {
		const set = serverDoc("a", { wpm: 300, wpmChangedAt: 8.64e15 });
		const clear = serverDoc("a", { wpm: null, wpmChangedAt: 8.64e15 });
		expect(mergeDocument(set, clear)).toEqual(mergeDocument(clear, set));
	});
});

describe("a record that holds a speed and is merged with itself", () => {
	it("is the same record, so a pass that changed nothing sends nothing (property)", () => {
		fc.assert(
			fc.property(speedArb, (x) => {
				const doc = copyOf(x);
				expect(mergeDocument(doc, doc)).toEqual(doc);
			}),
		);
	});
});
