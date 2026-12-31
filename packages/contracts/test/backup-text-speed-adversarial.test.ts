/*
 * Hostile and malformed Text Speeds in a backup file (ticket 143, gate:adversarial). Expected
 * values come from the ticket: the format's version goes up by one because a reader refuses
 * fields it does not know; older backups restore as before; a speed is a whole number from 100
 * to 1600 or null, always with its time, and a time is a whole millisecond from 1 to the latest
 * a Date can hold.
 */
import { describe, expect, it } from "vitest";
import {
	BACKUP_FORMAT,
	BACKUP_VERSION,
	isTextSpeedPair,
	parseBackup,
	validateBackup,
} from "../src/index";

const HASH = "a".repeat(64);

const doc = (overrides: Record<string, unknown> = {}) => ({
	id: "doc-1",
	title: "Notes",
	titleChangedAt: 0,
	language: "en",
	languageOverride: null,
	languageOverrideChangedAt: 0,
	contentHash: HASH,
	source: "own",
	position: { block: 0, offset: 4 },
	positionChangedAt: 2_000,
	progress: 0.3,
	createdAt: 1_000,
	lastReadAt: 2_000,
	deviceOnly: false,
	deviceOnlyChangedAt: 0,
	document: {
		version: 1,
		blocks: [{ kind: "paragraph", text: "one two three", spans: [] }],
	},
	...overrides,
});

const file = (documents: unknown[], version: unknown = BACKUP_VERSION) => ({
	format: BACKUP_FORMAT,
	version,
	exportedAt: 1_700_000_000_000,
	documents,
	sessions: [],
	trainingResults: [],
	dailyGoalChanges: [],
	settings: [],
});

const verdict = (value: unknown) => {
	const result = validateBackup(value);
	return result.ok ? "ok" : result.failure;
};

/** A file as text, with a raw JSON fragment standing in for the speed fields. */
const textWith = (rawFields: string, version: unknown = BACKUP_VERSION) => {
	const base = JSON.stringify(file([doc()], version));
	return base.replace(`"id":"doc-1"`, `${rawFields},"id":"doc-1"`);
};

describe("the version of a file", () => {
	it("is refused as damaged when it is a fraction, a string or below 1, and never read as 2", () => {
		for (const version of [2.5, 1.5, "2", "1", 0, -1, null, true, Number.NaN]) {
			expect(
				verdict(file([doc({ wpm: 450, wpmChangedAt: 5_000 })], version)),
				String(version),
			).not.toBe("ok");
		}
	});

	it("refuses 3 as newer, whatever it carries, and refuses a huge version as newer", () => {
		expect(verdict(file([], BACKUP_VERSION + 1))).toBe("newer-version");
		expect(verdict(file([], Number.MAX_SAFE_INTEGER))).toBe("newer-version");
	});

	it("reads version 1 without a speed exactly as before, and refuses version 1 with one", () => {
		expect(verdict(file([doc()], 1))).toBe("ok");
		expect(verdict(file([doc({ wpm: 300, wpmChangedAt: 5_000 })], 1))).toBe(
			"damaged",
		);
		expect(verdict(file([doc({ wpm: null, wpmChangedAt: 5_000 })], 1))).toBe(
			"damaged",
		);
		// Half a pair in version 1 is an unknown field, too.
		expect(verdict(file([doc({ wpm: 300 })], 1))).toBe("damaged");
	});
});

describe("the speed in a file of version 2", () => {
	it("takes the edges 100 and 1600 and refuses the values just outside them", () => {
		for (const wpm of [100, 1600])
			expect(
				verdict(file([doc({ wpm, wpmChangedAt: 5_000 })])),
				String(wpm),
			).toBe("ok");
		for (const wpm of [99, 1601, 0, -100, 99.999, 1600.0001, 300.5])
			expect(
				verdict(file([doc({ wpm, wpmChangedAt: 5_000 })])),
				String(wpm),
			).toBe("damaged");
	});

	it("refuses a speed that is text, a boolean, an object, an array or NaN as text", () => {
		for (const wpm of ["NaN", "300", "", true, {}, [300], []])
			expect(
				verdict(file([doc({ wpm, wpmChangedAt: 5_000 })])),
				String(wpm),
			).toBe("damaged");
	});

	it("refuses very long numbers, as JSON text, without reading them as a speed", () => {
		const fields = [
			// Overflows to Infinity.
			`"wpm":1e400,"wpmChangedAt":5000`,
			`"wpm":${"9".repeat(400)},"wpmChangedAt":5000`,
			// A time past 2^53 rounds to a value above the latest Date.
			`"wpm":300,"wpmChangedAt":${"9".repeat(40)}`,
			`"wpm":300,"wpmChangedAt":9007199254740993`,
			`"wpm":300,"wpmChangedAt":1e400`,
			`"wpm":300,"wpmChangedAt":-1e400`,
			`"wpm":-1e400,"wpmChangedAt":5000`,
		];
		for (const raw of fields)
			expect(parseBackup(textWith(raw)).ok, raw).toBe(false);
	});

	it("reads a long run of digits that is still a whole number in range", () => {
		// 300.00000000000000000001 is 300 as a double: whole and in range, so it is a speed.
		const result = parseBackup(
			textWith(`"wpm":300.00000000000000000001,"wpmChangedAt":5000`),
		);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.backup.documents[0]?.wpm).toBe(300);
	});

	it("refuses half a pair in every shape", () => {
		for (const fields of [
			{ wpm: 300 },
			{ wpm: null },
			{ wpmChangedAt: 5_000 },
			{ wpm: undefined, wpmChangedAt: 5_000 },
			{ wpm: 300, wpmChangedAt: null },
			{ wpm: null, wpmChangedAt: null },
			{ wpm: null, wpmChangedAt: undefined },
		]) {
			// JSON drops undefined, so this is exactly what a file would hold.
			const text = JSON.stringify(file([doc(fields)]));
			expect(parseBackup(text).ok, JSON.stringify(fields)).toBe(false);
		}
	});

	it("takes the smallest and the largest time, and refuses the ones beside them", () => {
		for (const at of [1, 8.64e15])
			expect(
				verdict(file([doc({ wpm: 300, wpmChangedAt: at })])),
				String(at),
			).toBe("ok");
		for (const at of [
			0,
			-0,
			-1,
			0.5,
			1.5,
			8.64e15 + 1,
			8.64e15 + 2,
			2 ** 53,
			2 ** 53 + 2,
		])
			expect(
				verdict(file([doc({ wpm: 300, wpmChangedAt: at })])),
				String(at),
			).toBe("damaged");
	});

	it("refuses an unknown field beside the speed, and a duplicate document", () => {
		expect(
			verdict(file([doc({ wpm: 300, wpmChangedAt: 5_000, wpmSource: "x" })])),
		).toBe("damaged");
		expect(
			verdict(
				file([
					doc({ wpm: 300, wpmChangedAt: 5_000 }),
					doc({ id: "doc-2", wpm: 450, wpmChangedAt: 6_000 }),
				]),
			),
		).toBe("damaged"); // same content hash twice
	});

	it("refuses the prototype keys as speeds without polluting anything", () => {
		const text = textWith(
			`"__proto__":{"wpm":300},"wpm":300,"wpmChangedAt":5000`,
		);
		const result = parseBackup(text);
		expect(result.ok).toBe(false);
		expect(({} as Record<string, unknown>).wpm).toBeUndefined();
	});

	it("is read the same twice (a read changes nothing)", () => {
		const text = JSON.stringify(file([doc({ wpm: 300, wpmChangedAt: 5_000 })]));
		const first = parseBackup(text);
		const second = parseBackup(text);
		expect(first).toEqual(second);
	});
});

describe("the pair check on its own", () => {
	it("agrees with the file reader on every combination of edge values", () => {
		const speeds: unknown[] = [
			undefined,
			null,
			99,
			100,
			1600,
			1601,
			300.5,
			"300",
			Number.NaN,
		];
		const times: unknown[] = [
			undefined,
			null,
			0,
			1,
			8.64e15,
			8.64e15 + 1,
			1.5,
			"5",
			Number.NaN,
		];
		for (const wpm of speeds) {
			for (const wpmChangedAt of times) {
				const text = JSON.stringify(file([doc({ wpm, wpmChangedAt })]));
				// A file holds what JSON keeps: NaN becomes null, undefined drops.
				const kept = JSON.parse(text).documents[0] as Record<string, unknown>;
				expect(
					parseBackup(text).ok,
					`${String(wpm)} / ${String(wpmChangedAt)}`,
				).toBe(isTextSpeedPair(kept.wpm, kept.wpmChangedAt));
			}
		}
	});
});
