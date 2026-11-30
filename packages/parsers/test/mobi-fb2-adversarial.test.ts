/**
 * Adversarial tests for ticket #27 (MOBI, AZW3, FB2). Every expected value comes from the
 * ticket, the notes, a cited outside source or a hand count in the test, never from running
 * the parser. Some of these fail by design: they record defects.
 */
import type { Block } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { parse } from "../src/index";
import { blocksOf, expectError, textsOf, utf8 } from "./helpers";
import { join, mobi6 } from "./mobi-builder";

const NS = "http://www.gribuser.ru/xml/fictionbook/2.0";

const fb2 = (body: string, prolog = ""): Uint8Array =>
	utf8(
		`<?xml version="1.0" encoding="utf-8"?>${prolog}<FictionBook xmlns="${NS}"><body>${body}</body></FictionBook>`,
	);

const spanCount = (blocks: Block[]): number =>
	blocks.reduce((n, b) => n + ("spans" in b ? b.spans.length : 0), 0);

/** The median of three runs, so one slow garbage collection does not decide a ratio. */
async function medianMillis(run: () => Promise<unknown>): Promise<number> {
	const times: number[] = [];
	for (let i = 0; i < 3; i++) {
		const start = performance.now();
		await run();
		times.push(performance.now() - start);
	}
	times.sort((a, b) => a - b);
	return times[1] as number;
}

describe("adversarial: nested emphasis must not multiply the output", {
	timeout: 120_000,
}, () => {
	// Hand count: `<emphasis>` is 10 bytes and `<p>x</p>` is 8. One emphasis around n
	// paragraphs marks each of them once, so n spans. Nesting the same emphasis 64 times
	// marks the same characters with the same kind: a reader renders it exactly as one, so the
	// honest output is still n spans. Spans exactly equal in kind, start and end carry nothing.
	const n = 20_000;
	const nested = (depth: number) =>
		`<section>${"<emphasis>".repeat(depth)}${"<p>x</p>".repeat(n)}</section>`;

	it("keeps no two identical spans on one FB2 block", async () => {
		const blocks = blocksOf(await parse(fb2(nested(64)), "book.fb2"));
		for (const block of blocks.slice(0, 50)) {
			if (!("spans" in block)) continue;
			const keys = block.spans.map((s) => `${s.kind}:${s.start}:${s.end}`);
			expect(new Set(keys).size).toBe(keys.length);
		}
	});

	it("gives FB2 spans in proportion to the input, not 64 times it", async () => {
		// 64 nested and 1 deep differ by 630 bytes over 160 kB of paragraphs, so the honest
		// span counts are both n. Allow 2x for any reading that keeps a second span per block.
		const one = spanCount(blocksOf(await parse(fb2(nested(1)), "book.fb2")));
		const deep = spanCount(blocksOf(await parse(fb2(nested(64)), "book.fb2")));
		expect(one).toBe(n);
		expect(deep).toBeLessThanOrEqual(2 * one);
	});

	it("takes about as long for 64 nested emphases as for one", async () => {
		// Relative, not absolute: the same paragraphs with one emphasis are the yardstick.
		const one = fb2(nested(1));
		const deep = fb2(nested(64));
		await parse(one, "book.fb2"); // warm the JIT
		const base = await medianMillis(() => parse(one, "book.fb2"));
		const slow = await medianMillis(() => parse(deep, "book.fb2"));
		expect(slow).toBeLessThan(base * 4 + 50);
	});

	it("gives MOBI spans in proportion to the input too (the HTML reader under it)", async () => {
		const html = (depth: number) =>
			`<html><body>${"<i>".repeat(depth)}${"<p>x</p>".repeat(n)}</body></html>`;
		const one = spanCount(
			blocksOf(await parse(mobi6({ html: html(1) }), "b.mobi")),
		);
		const deep = spanCount(
			blocksOf(await parse(mobi6({ html: html(64) }), "b.mobi")),
		);
		expect(deep).toBeLessThanOrEqual(2 * Math.max(one, 1));
	});
});

describe("adversarial: the format comes from the bytes", () => {
	// The ticket #27 notes (.planning/notes/2.0/23-27-formats.md l.198): "Use magic bytes, not
	// extensions, for the 2.0 dispatch". MOBI already follows it (mobi.test.ts "is recognised
	// by its bytes, whatever the file is called"). An FB2 starts with `<?xml` and its root
	// element is `FictionBook` in the namespace above, which is the magic to look for.
	const file = fb2(
		"<section><title><p>Chapter</p></title><p>Body text.</p></section>",
	);

	it("reads an FB2 named .xml as a book, not as its markup", async () => {
		expect(textsOf(await parse(file, "book.xml"))).toEqual([
			"Chapter",
			"Body text.",
		]);
	});

	it("reads an FB2 with no extension as a book", async () => {
		expect(textsOf(await parse(file, "book"))).toEqual([
			"Chapter",
			"Body text.",
		]);
	});

	it("reads an FB2 whose extension is upper case", async () => {
		expect(textsOf(await parse(file, "BOOK.FB2"))).toEqual([
			"Chapter",
			"Body text.",
		]);
	});
});

describe("adversarial: MOBI trailing entries", () => {
	// A record ends with `<p>Hello</p>` and one trailing entry of three bytes. With flag bit 1
	// set the last byte 0x83 is read backwards as a variable-width size: high bit set ends the
	// number, low seven bits give 3, the size of the whole entry (Calibre
	// ebooks/mobi/reader/mobi6.py sizeof_trailing_entry; MobileRead wiki "MOBI", Trailing
	// entries). So the text is `<p>Hello</p>` and nothing else.
	const record = join(utf8("<p>Hello</p>"), Uint8Array.of(0xaa, 0xbb, 0x83));

	it("drops a trailing entry for the usual header length", async () => {
		const book = mobi6({ records: [record], textLength: 12, trailingFlags: 2 });
		expect(textsOf(await parse(book, "b.mobi"))).toEqual(["Hello"]);
	});

	it("drops it for a MOBI header longer than 500 bytes too", async () => {
		// Calibre ebooks/mobi/reader/headers.py BookHeader reads the extra-data flags at 0xF2
		// whenever the header is at least 0xE4 long and the version is 5 or more, with no
		// upper bound on the length; foliate-js mobi.js reads them with no length check.
		const book = mobi6({
			records: [record],
			textLength: 12,
			trailingFlags: 2,
			headerLength: 600,
		});
		expect(textsOf(await parse(book, "b.mobi"))).toEqual(["Hello"]);
	});
});

describe("adversarial: DRM, and only DRM, is drm", () => {
	it("reports both Mobipocket encryption schemes as drm", async () => {
		// Calibre MobiReader: `if self.book_header.encryption_type != 0: raise DRMError`.
		// The PalmDOC header's encryption field is 1 (old Mobipocket) or 2 (Mobipocket).
		for (const encryption of [1, 2]) {
			expectError(await parse(mobi6({ encryption }), "b.azw"), "drm");
		}
	});

	it("does not call a book drm because its text names the KFX envelope", async () => {
		// The envelope is `\xeaDRMION\xee` at byte 0 (Calibre, as mobi.ts cites). The same
		// bytes inside the text of an unprotected book are only text.
		const html = join(
			utf8("<p>a "),
			Uint8Array.of(0xea),
			utf8("DRMION"),
			Uint8Array.of(0xee),
			utf8(" b</p>"),
		);
		const outcome = await parse(mobi6({ html, codepage: 1252 }), "b.mobi");
		// Windows-1252 0xEA is ê and 0xEE is î (WHATWG index-windows-1252).
		expect(textsOf(outcome)).toEqual(["a êDRMIONî b"]);
	});
});

describe("adversarial: encodings", () => {
	it("maps the Windows-1252 bytes 0x80 to 0x9F the way WHATWG does", async () => {
		// WHATWG Encoding, index-windows-1252: 0x80 → U+20AC €, 0x93 → U+201C “,
		// 0x94 → U+201D ”, 0x9F → U+0178 Ÿ.
		const html = join(
			utf8("<p>"),
			Uint8Array.of(0x93, 0x80, 0x9f, 0x94),
			utf8("</p>"),
		);
		const outcome = await parse(mobi6({ html, codepage: 1252 }), "b.mobi");
		expect(textsOf(outcome)).toEqual(["“€Ÿ”"]);
	});

	it("reads an FB2 declared as KOI8-R", async () => {
		// RFC 1489 / WHATWG index-koi8-r: П F0, р D2, и C9, в D7, е C5, т D4.
		const head = utf8(
			`<?xml version="1.0" encoding="koi8-r"?><FictionBook xmlns="${NS}"><body><section><p>`,
		);
		const tail = utf8("</p></section></body></FictionBook>");
		const book = join(
			head,
			Uint8Array.of(0xf0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4),
			tail,
		);
		expect(textsOf(await parse(book, "b.fb2"))).toEqual(["Привет"]);
	});
});

describe("adversarial: FB2 sections are the chapters", () => {
	it("gives sibling sections the same level and a nested one the next", async () => {
		// Ticket #27: "FB2 parses in xmlMode with its sections as chapters"; fb2.ts: a
		// section's title is a heading at its nesting depth.
		const body =
			"<section><title><p>One</p></title><p>a</p>" +
			"<section><title><p>One.1</p></title><p>b</p></section></section>" +
			"<section><title><p>Two</p></title><p>c</p></section>";
		const blocks = blocksOf(await parse(fb2(body), "b.fb2"));
		const headings = blocks.flatMap((b) =>
			b.kind === "heading" ? [[b.text, b.level]] : [],
		);
		expect(headings).toEqual([
			["One", 1],
			["One.1", 2],
			["Two", 1],
		]);
	});

	it("leaves the notes body out however it is cased", async () => {
		const xml =
			`<?xml version="1.0"?><FictionBook xmlns="${NS}">` +
			"<body><section><p>story</p></section></body>" +
			'<body name="NOTES"><section><p>footnote</p></section></body></FictionBook>';
		expect(textsOf(await parse(utf8(xml), "b.fb2"))).toEqual(["story"]);
	});
});
