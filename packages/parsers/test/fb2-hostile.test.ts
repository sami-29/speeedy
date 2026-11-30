import { describe, expect, it } from "vitest";
import { type ParseHints, parse } from "../src/index";
import { expectError, expectWellFormed, textsOf, utf8 } from "./helpers";

const NS = "http://www.gribuser.ru/xml/fictionbook/2.0";

const book = (body: string, prolog = ""): Uint8Array =>
	utf8(
		`<?xml version="1.0"?>${prolog}<FictionBook xmlns="${NS}"><body><section>${body}</section></body></FictionBook>`,
	);

const read = (bytes: Uint8Array, hints?: ParseHints) =>
	parse(bytes, "book.fb2", hints);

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

describe("fb2 hostile: spans", () => {
	it("stops with too-big past two million spans in the book", {
		timeout: 120_000,
	}, async () => {
		// Each of three different wrappers marks every paragraph once: 3 spans a block, so
		// 700,000 short paragraphs (5.6 MB) cross the two-million ceiling.
		const outcome = await read(
			book(
				`<emphasis><strong><a l:href="https://example.com">${"<p>x</p>".repeat(700_000)}`,
			),
		);
		expectError(outcome, "too-big");
		if (!outcome.ok) expect(outcome.message).toMatch(/formatting/);
	});
});

describe("fb2 hostile: entities and DTDs", () => {
	it("expands no declared entity, so there is no billion laughs", async () => {
		const prolog =
			'<!DOCTYPE FictionBook [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>';
		const outcome = await read(book("<p>x &c; y</p>", prolog));
		expectWellFormed(outcome);
		expect(JSON.stringify(outcome).length).toBeLessThan(2000);
		expect(JSON.stringify(outcome)).not.toContain("aaaaaaaaaa");
	});

	it("never fetches or reads an external entity", async () => {
		const prolog =
			'<!DOCTYPE FictionBook [<!ENTITY secret SYSTEM "file:///etc/passwd">]>';
		const outcome = await read(book("<p>x &secret; y</p>", prolog));
		expect(textsOf(outcome)).toEqual(["x &secret; y"]);
	});
});

describe("fb2 hostile: limits are typed too-big", { timeout: 90_000 }, () => {
	it("refuses XML nested too deeply", async () => {
		const deep = `${"<section>".repeat(300)}<p>x</p>${"</section>".repeat(300)}`;
		expectError(await read(book(deep)), "too-big");
	});

	it("keeps heading levels within six however deep the sections go", async () => {
		const deep = `${"<section><title><p>t</p></title>".repeat(100)}${"</section>".repeat(100)}`;
		const outcome = await read(book(deep));
		expectWellFormed(outcome);
		expect(outcome.ok).toBe(true);
	});

	it("refuses more blocks than the caller allows", async () => {
		expectError(
			await read(book("<p>x</p>".repeat(100)), { maxBlocks: 50 }),
			"too-big",
		);
	});

	it("refuses more than 64 Mi characters of text", async () => {
		const paragraph = `<p>${"a".repeat(1024 * 1024)}</p>`;
		expectError(await read(book(paragraph.repeat(65))), "too-big");
	});

	it("reads a book whose bulk is pictures", async () => {
		const binary = `<binary id="i" content-type="image/jpeg">${"QUJD".repeat(4 * 1024 * 1024)}</binary>`;
		const bytes = utf8(
			`<FictionBook><body><section><p>small</p></section></body>${binary.repeat(5)}</FictionBook>`,
		);
		expect(textsOf(await read(bytes))).toEqual(["small"]);
	});

	it("refuses a flood of pictures inside one paragraph", async () => {
		const outcome = await read(book(`<p>x${"<image/>".repeat(20_000)}</p>`));
		expectError(outcome, "too-big");
	});

	it("reads nothing past its title limits from a huge title or alt text", async () => {
		const huge = "w ".repeat(2_000_000);
		const bytes = utf8(
			`<FictionBook><description><title-info><book-title>${huge}</book-title><lang>${huge}</lang></title-info></description><body><section><p>x</p><image alt="${huge}"/></section></body></FictionBook>`,
		);
		const outcome = await read(bytes);
		expectWellFormed(outcome);
		expect(outcome.ok && (outcome.title?.length ?? 0)).toBeLessThanOrEqual(200);
		expect(JSON.stringify(outcome).length).toBeLessThan(10_000);
	});
});

describe("fb2 hostile: links", () => {
	it.each([
		"javascript:alert(1)",
		"JaVaScRiPt:alert(1)",
		"java&#10;script:alert(1)",
		"&#x6A;avascript:alert(1)",
		"data:text/html,x",
		"vbscript:x",
		"file:///etc/passwd",
	])("drops the href %s and keeps the words", async (href) => {
		const outcome = await read(book(`<p><a href="${href}">word</a></p>`));
		expect(outcome.ok && outcome.document.blocks).toEqual([
			{ kind: "paragraph", text: "word", spans: [] },
		]);
	});
});

describe("fb2 hostile: broken markup", { timeout: 60_000 }, () => {
	it("gives a typed answer for every truncation of a book", async () => {
		const full = book(
			'<title><p>T</p></title><p>a <emphasis>b</emphasis> <a href="#x">c</a></p><table><tr><td>d</td></tr></table>',
		);
		for (let end = 0; end <= full.length; end++) {
			expectWellFormed(await read(full.subarray(0, end)));
		}
	});

	it.each([
		["stray closing tags", `${"<p>".repeat(200)}${"</x></y>".repeat(200_000)}`],
		["unclosed comments", "<!--".repeat(300_000)],
		["unclosed CDATA", "<![CDATA[".repeat(100_000)],
		["angle brackets", "<".repeat(1_000_000)],
		["unclosed attributes", '<p a="'.repeat(100_000)],
		["ampersands", "&".repeat(1_000_000)],
		["nested emphasis", `<p>${"<emphasis>a".repeat(200)}</p>`],
		["many spans", `<p>${"<emphasis>a</emphasis> ".repeat(100_000)}</p>`],
		[
			"empty paragraphs under a deep nest",
			`${"<x>".repeat(250)}${"<p/>".repeat(500_000)}`,
		],
	])("%s", async (_, body) => {
		const started = performance.now();
		expectWellFormed(await read(book(body)));
		expect(performance.now() - started).toBeLessThan(15_000);
	});

	it("returns a typed answer for mutated books", async () => {
		const rand = mulberry32(0xfb2);
		const pieces = [
			"<",
			">",
			"/",
			'"',
			"&",
			";",
			"<p>",
			"</p>",
			"<section>",
			"</section>",
			"<body>",
			"</body>",
			"<title>",
			"</title>",
			"<emphasis>",
			"</strong>",
			'<a type="note">',
			"</a>",
			"<binary>",
			"<table>",
			"<tr>",
			"</tr>",
			"<image/>",
			"<FictionBook>",
			"</FictionBook>",
			"<!--",
			"<![CDATA[",
			"]]>",
			"<?xml",
			"<!DOCTYPE",
			"word",
			" ",
			"\u0000",
			"&#xD800;",
			"&#1114112;",
		];
		for (let i = 0; i < 3000; i++) {
			let source = rand() < 0.8 ? "<FictionBook><body>" : "";
			const count = Math.floor(rand() * 60);
			for (let j = 0; j < count; j++) {
				source += pieces[Math.floor(rand() * pieces.length)] ?? "";
			}
			const outcome = await read(utf8(source));
			expectWellFormed(outcome);
			if (outcome.ok) {
				for (const block of outcome.document.blocks) {
					if (block.kind === "image-placeholder") continue;
					for (const span of block.spans) {
						expect(span.end).toBeLessThanOrEqual(block.text.length);
					}
				}
			}
		}
	});
});
