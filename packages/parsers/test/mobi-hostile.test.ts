import { readFileSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { describe, expect, it } from "vitest";
import { type ParseHints, parse } from "../src/index";
import { expectError, expectWellFormed, textsOf, utf8 } from "./helpers";
import {
	azw3,
	huffRecords,
	join,
	kf8Records,
	mobi6,
	NONE,
	type Phrase,
	pdb,
	record0,
	u32,
} from "./mobi-builder";

const read = (bytes: Uint8Array, hints?: ParseHints) =>
	parse(bytes, "book.mobi", hints);

/** A small seeded generator, so a failing case can be replayed exactly. */
function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const patch32 = (record: Uint8Array, at: number, value: number): Uint8Array => {
	const out = record.slice();
	out.set(u32(value), at);
	return out;
};

describe("mobi hostile: the record table lies", () => {
	const records = () => [record0({ textRecords: 1 }), utf8("<p>intact</p>")];

	it("reads the honest file the lies are made from", async () => {
		expect(textsOf(await read(pdb(records())))).toEqual(["intact"]);
	});

	it("refuses offsets out of order, which could count one record many times", async () => {
		const swapped = pdb(records(), { offsets: ([a = 0, b = 0]) => [b, a] });
		expectError(await read(swapped), "unsupported");
		const outside = pdb(records(), { offsets: ([a = 0]) => [a, 99_999_999] });
		expectError(await read(outside), "unsupported");
	});

	it("refuses more records than the file can hold, and none at all", async () => {
		expectError(await read(pdb(records(), { count: 60_000 })), "unsupported");
		expectError(await read(pdb(records(), { count: 0 })), "unsupported");
	});

	it("refuses more text records than there are", async () => {
		const file = pdb([record0({ textRecords: 9000 }), utf8("<p>x</p>")]);
		expectError(await read(file), "unsupported");
	});

	it("gives a typed answer for every truncation of the real books", async () => {
		for (const name of ["calibre.mobi", "calibre.azw3"]) {
			const bytes = new Uint8Array(
				readFileSync(pathJoin(import.meta.dirname, "fixtures", "mobi", name)),
			);
			for (let end = 0; end < 4000; end += 37) {
				expectWellFormed(await read(bytes.subarray(0, end)));
			}
			for (let end = 4000; end < bytes.length; end += 997) {
				expectWellFormed(await read(bytes.subarray(0, end)));
			}
		}
	});

	it("survives an EXTH block with absurd counts and sizes", async () => {
		const header = record0({ textRecords: 1, exth: [[503, "T"]] });
		const exth = 16 + 232;
		for (const lie of [
			patch32(header, exth + 8, 0xffffffff),
			patch32(header, exth + 16, 0),
			patch32(header, exth + 16, 0xffffffff),
			patch32(header, 20, 0xffffffff),
			patch32(header, 84, 0xffffffff),
			patch32(header, 88, 0xffffffff),
		]) {
			expectWellFormed(await read(pdb([lie, utf8("<p>x</p>")])));
		}
	});

	it("survives a boundary record that points anywhere", async () => {
		for (const boundary of [0, 1, 2, 500, NONE]) {
			const header = record0({
				textRecords: 1,
				exth: [[121, u32(boundary)]],
			});
			const outcome = await read(pdb([header, utf8("<p>old</p>")]));
			expect(textsOf(outcome)).toEqual(["old"]);
		}
	});

	it("refuses an unknown compression", async () => {
		expectError(await read(mobi6({ compression: 3 })), "unsupported");
	});
});

describe("mobi hostile: size limits are typed too-big", {
	timeout: 90_000,
}, () => {
	/** PalmDOC: one letter, then back references of ten bytes each. */
	const palmBomb = (output: number): Uint8Array => {
		const out = [0x61];
		for (let n = 1; n < output; n += 10) out.push(0x80, 0x0f);
		return Uint8Array.from(out);
	};

	it("caps what one PalmDOC record may produce", async () => {
		const file = mobi6({ compression: 2, records: [palmBomb(70_000)] });
		expectError(await read(file), "too-big");
	});

	it("caps one stored record the same way", async () => {
		const file = mobi6({ records: [new Uint8Array(70_000).fill(0x61)] });
		expectError(await read(file), "too-big");
	});

	it("refuses a back reference to before the record", async () => {
		const file = mobi6({
			compression: 2,
			records: [Uint8Array.of(0x61, 0x80, 0x40)],
		});
		expectError(await read(file), "unsupported");
	});

	it("caps the whole text at 96 MiB across records", async () => {
		const record = palmBomb(64_000);
		const records = Array.from({ length: 1600 }, () => record);
		expectError(await read(mobi6({ compression: 2, records })), "too-big");
	});

	it("caps HUFF output by its ratio to the compressed bytes", async () => {
		const phrases = new Map<number, Phrase>([
			[1, { data: new Uint8Array(32_000).fill(0x61), literal: true }],
		]);
		const records = Array.from({ length: 40 }, () => Uint8Array.of(1, 1));
		const file = mobi6({
			compression: 17480,
			records,
			extra: huffRecords(phrases),
		});
		expectError(await read(file), "too-big");
	});

	it("refuses more blocks than the caller allows", async () => {
		const html = `<html><body>${"<p>x</p>".repeat(100)}</body></html>`;
		expectError(await read(mobi6({ html }), { maxBlocks: 50 }), "too-big");
	});

	it("refuses HTML nested too deeply", async () => {
		const html = `<html><body>${"<div>".repeat(600)}x</body></html>`;
		expectError(await read(mobi6({ html })), "too-big");
	});

	it("stops when the time runs out", async () => {
		const record = palmBomb(64_000);
		const records = Array.from({ length: 1000 }, () => record);
		const outcome = await read(mobi6({ compression: 2, records }), {
			maxMillis: 1,
		});
		expect(expectError(outcome, "too-big").message).toContain("too long");
	});
});

describe("mobi hostile: HUFF/CDIC dictionaries", { timeout: 60_000 }, () => {
	const huff = (
		phrases: [number, Phrase][],
		data: number[] = [1],
	): Uint8Array =>
		mobi6({
			compression: 17480,
			records: [Uint8Array.from(data)],
			extra: huffRecords(new Map(phrases)),
		});
	const more = (...codes: number[]): Phrase => ({
		data: Uint8Array.from(codes),
		literal: false,
	});

	it("refuses a phrase that contains itself, directly or in a ring", async () => {
		expectError(await read(huff([[1, more(1)]])), "unsupported");
		expectError(
			await read(
				huff([
					[1, more(2)],
					[2, more(3)],
					[3, more(1)],
				]),
			),
			"unsupported",
		);
	});

	it("refuses phrases nested too deeply", async () => {
		const chain: [number, Phrase][] = [];
		for (let k = 1; k < 60; k++) chain.push([k, more(k + 1)]);
		expectError(await read(huff(chain)), "too-big");
	});

	it("stops phrases that double at every level at the record size", async () => {
		const doubling: [number, Phrase][] = [
			[31, { data: utf8("aaaaaaaa"), literal: true }],
		];
		for (let k = 1; k < 31; k++) doubling.push([k, more(k + 1, k + 1)]);
		expectError(await read(huff(doubling)), "too-big");
	});

	it("expands each phrase once, so doubling empty phrases costs nothing", async () => {
		const doubling: [number, Phrase][] = [
			[31, { data: new Uint8Array(0), literal: true }],
		];
		for (let k = 1; k < 31; k++) doubling.push([k, more(k + 1, k + 1)]);
		expectError(await read(huff(doubling)), "empty");
	});

	it("refuses a code of length 0, which would never move on", async () => {
		const [table, cdic] = huffRecords() as [Uint8Array, Uint8Array];
		const broken = table.slice();
		broken.fill(0, 24, 24 + 1024);
		const file = mobi6({
			compression: 17480,
			records: [Uint8Array.of(1)],
			extra: [broken, cdic],
		});
		expectError(await read(file), "unsupported");
	});

	it("refuses damaged tables and dictionaries", async () => {
		const [table, cdic] = huffRecords() as [Uint8Array, Uint8Array];
		const cases: Uint8Array[][] = [
			[table.subarray(0, 100), cdic],
			[patch32(table, 8, 0xffffffff), cdic],
			[patch32(table, 12, 0xffffffff), cdic],
			[table, cdic.subarray(0, 20)],
			[table, patch32(cdic, 4, 0xffffffff)],
			[table, patch32(cdic, 12, 31)],
			[cdic, table],
		];
		for (const extra of cases) {
			const file = mobi6({
				compression: 17480,
				records: [utf8("<p>x</p>")],
				extra,
			});
			const outcome = await read(file);
			expectWellFormed(outcome);
			expect(outcome.ok).toBe(false);
		}
		for (const lie of [{ huff: 0xffffffff }, { huffCount: 0xffffffff }]) {
			expectError(
				await read(mobi6({ compression: 17480, ...lie })),
				"unsupported",
			);
		}
	});
});

describe("mobi hostile: KF8 indexes", { timeout: 60_000 }, () => {
	const shell = "<html><body></body></html>";
	const at = shell.indexOf("</body>");
	const sections = [
		{ skeleton: shell, fragments: [{ at, text: "<p>safe</p>" }] },
	];
	/** Records: header, one text record, skeleton index (2), fragment index (2). */
	const book = (change: (records: Uint8Array[]) => void): Uint8Array => {
		const records = kf8Records({ sections });
		change(records);
		return pdb(records);
	};
	const edit = (record: number, offset: number, value: number) =>
		book((records) => {
			records[record] = patch32(records[record] as Uint8Array, offset, value);
		});

	it("reads the honest book the lies are made from", async () => {
		expect(textsOf(await read(book(() => {})))).toEqual(["safe"]);
	});

	it("answers quickly, with a type, for every lying number in the indexes", async () => {
		for (const record of [2, 3, 4, 5]) {
			for (const offset of [0, 4, 20, 24, 192, 196, 200]) {
				for (const value of [0, 1, 0xffff, 0x7fffffff, 0xffffffff]) {
					expectWellFormed(await read(edit(record, offset, value)));
				}
			}
		}
	});

	it("refuses an index that is missing", async () => {
		expectError(await read(azw3({ skel: 900 })), "unsupported");
		expectError(await read(azw3({ frag: NONE })), "unsupported");
		expectError(await read(azw3({ skel: 1 })), "unsupported");
	});

	it("refuses sections that read the same text over and over", async () => {
		const records = kf8Records({
			sections: Array.from({ length: 50 }, () => ({ skeleton: shell })),
		});
		// Point every skeleton at the first one's bytes: 50 sections out of one.
		const data = (records[3] as Uint8Array).slice();
		const view = new DataView(data.buffer);
		const table = view.getUint32(20);
		for (let i = 0; i < 50; i++) {
			const entry = view.getUint16(table + 4 + i * 2);
			// Name length, name, control byte, fragment count, then the start.
			const start = entry + 1 + (data[entry] as number) + 2;
			let end = start;
			while (((data[end] as number) & 0x80) === 0) end++;
			data.fill(0, start, end);
			data[end] = 0x80;
		}
		records[3] = data;
		records[1] = (records[1] as Uint8Array).subarray(0, shell.length * 2);
		expectError(await read(pdb(records)), "unsupported");
	});

	it("caps the bytes moved by fragments that jump back and forth", async () => {
		const skeleton = `<html><body>${" ".repeat(900_000)}</body></html>`;
		const fragments = Array.from({ length: 3000 }, (_, i) => ({
			at: i % 2 === 0 ? 0 : 900_000,
			text: "x",
		}));
		const file = azw3({ sections: [{ skeleton, fragments }] });
		expectError(await read(file), "too-big");
	});

	it("places fragments with wild positions somewhere inside the section", async () => {
		const file = azw3({
			sections: [
				{
					skeleton: "<p>base</p>",
					fragments: [
						{ at: 1_000_000, text: "<p>far</p>" },
						{ at: -1_000_000, text: "<p>near</p>" },
					],
				},
			],
		});
		expectWellFormed(await read(file));
	});
});

describe("mobi hostile: no superlinear blowup", { timeout: 60_000 }, () => {
	it.each([
		["unclosed page breaks", "<mbp:pagebreak ".repeat(200_000)],
		["spaces after a <", `<${" ".repeat(3_000_000)}`],
		["many page breaks", "<mbp:pagebreak/>a".repeat(200_000)],
		[
			"stray closing tags",
			`${"<div>".repeat(500)}${"</p></x>".repeat(100_000)}`,
		],
	])("%s", async (_, body) => {
		const started = performance.now();
		expectWellFormed(await read(mobi6({ html: `<html><body>${body}` })));
		expect(performance.now() - started).toBeLessThan(15_000);
	});

	it("takes a title full of entities and angle brackets", async () => {
		const outcome = await read(
			mobi6({ exth: [[503, `<script>${"&amp;<".repeat(10_000)}`]] }),
		);
		expect(outcome.ok && (outcome.title?.length ?? 0)).toBeLessThanOrEqual(200);
		expectWellFormed(outcome);
	});
});

describe("mobi hostile: fuzz", { timeout: 90_000 }, () => {
	it("returns a typed answer for mutated books of every kind", async () => {
		const fixture = (name: string) =>
			new Uint8Array(
				readFileSync(pathJoin(import.meta.dirname, "fixtures", "mobi", name)),
			);
		const seeds = [
			fixture("calibre.mobi"),
			fixture("calibre.azw3"),
			mobi6({ compression: 17480, extra: huffRecords() }),
			mobi6({ compression: 2, trailingFlags: 3 }),
			azw3({
				sections: [
					{
						skeleton: "<html><body></body></html>",
						fragments: [{ at: 12, text: "<p>one</p>" }],
					},
				],
			}),
		];
		const rand = mulberry32(0x6b696e64);
		for (let i = 0; i < 4000; i++) {
			const seed = seeds[i % seeds.length] as Uint8Array;
			const copy = seed.slice();
			// Most mutations land in the headers and tables at the front.
			const reach = rand() < 0.7 ? Math.min(copy.length, 4000) : copy.length;
			const changes = 1 + Math.floor(rand() * 8);
			for (let c = 0; c < changes; c++) {
				const where = Math.floor(rand() * reach);
				// Keep the file recognisable as a Mobipocket database.
				if (where >= 60 && where < 68) continue;
				copy[where] = rand() < 0.3 ? 0xff : Math.floor(rand() * 256);
			}
			expectWellFormed(await read(copy, { maxMillis: 5000 }));
		}
	});

	it("returns a typed answer for random bytes behind the magic", async () => {
		const rand = mulberry32(7);
		for (let i = 0; i < 500; i++) {
			const bytes = new Uint8Array(78 + Math.floor(rand() * 600));
			for (let j = 32; j < bytes.length; j++) {
				bytes[j] = Math.floor(rand() * 256);
			}
			bytes.set(utf8("BOOKMOBI"), 60);
			expectWellFormed(await read(join(bytes)));
		}
	});
});
