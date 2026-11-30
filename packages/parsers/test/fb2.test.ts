import { describe, expect, it } from "vitest";
import { parse } from "../src/index";
import { blocksOf, expectError, expectSuccess, textsOf, utf8 } from "./helpers";

const NS = "http://www.gribuser.ru/xml/fictionbook/2.0";

const fb2 = (body: string, description = ""): Uint8Array =>
	utf8(
		`<?xml version="1.0" encoding="UTF-8"?><FictionBook xmlns="${NS}" xmlns:l="http://www.w3.org/1999/xlink"><description>${description}</description>${body}</FictionBook>`,
	);

const read = (bytes: Uint8Array) => parse(bytes, "book.fb2");

describe("fb2", () => {
	it("turns sections into chapters, a heading level per depth", async () => {
		const result = expectSuccess(
			await read(
				fb2(
					"<body><section><title><p>One</p></title><p>Text one.</p><section><title><p>Inner</p></title><subtitle>Sub</subtitle><p>Text two.</p></section></section><section><title><p>Two</p></title><p>Text three.</p></section></body>",
				),
			),
		);
		expect(result.format).toBe("fb2");
		expect(result.document.blocks).toEqual([
			{ kind: "heading", level: 1, text: "One", spans: [] },
			{ kind: "paragraph", text: "Text one.", spans: [] },
			{ kind: "heading", level: 2, text: "Inner", spans: [] },
			{ kind: "heading", level: 3, text: "Sub", spans: [] },
			{ kind: "paragraph", text: "Text two.", spans: [] },
			{ kind: "heading", level: 1, text: "Two", spans: [] },
			{ kind: "paragraph", text: "Text three.", spans: [] },
		]);
	});

	it("takes the book title and language from the title info only", async () => {
		const result = expectSuccess(
			await read(
				fb2(
					"<body><section><p>Merhaba.</p></section></body>",
					"<title-info><book-title>The &quot;Lamp&quot;</book-title><lang>tr</lang></title-info><src-title-info><book-title>Original</book-title><lang>en</lang></src-title-info>",
				),
			),
		);
		expect(result.title).toBe('The "Lamp"');
		expect(result.language).toEqual({ code: "tr", source: "metadata" });
		expect(textsOf(result)).toEqual(["Merhaba."]);
	});

	it("keeps emphasis, strong and safe links, and drops footnote markers and notes", async () => {
		const result = await read(
			fb2(
				'<body><section><p>A <emphasis>slow</emphasis> <strong>tide</strong><a l:href="#n1" type="note">[1]</a> and <a l:href="https://example.org/">a link</a> and <a l:href="javascript:alert(1)">no</a>.</p></section></body><body name="notes"><section id="n1"><p>The note.</p></section></body><body name="comments"><section><p>A comment.</p></section></body>',
			),
		);
		expect(blocksOf(result)).toEqual([
			{
				kind: "paragraph",
				text: "A slow tide and a link and no.",
				spans: [
					{ kind: "emphasis", start: 2, end: 6 },
					{ kind: "strong", start: 7, end: 11 },
					{
						kind: "link",
						start: 16,
						end: 22,
						href: "https://example.org/",
					},
				],
			},
		]);
	});

	it("keeps image alt text and no image bytes", async () => {
		const result = await read(
			fb2(
				'<body><section><p>Before.</p><image l:href="#i" alt="A lamp"/></section></body><binary id="i" content-type="image/png">iVBORw0KGgo=</binary>',
			),
		);
		expect(blocksOf(result)).toEqual([
			{ kind: "paragraph", text: "Before.", spans: [] },
			{ kind: "image-placeholder", alt: "A lamp" },
		]);
		expect(JSON.stringify(result)).not.toContain("iVBOR");
	});

	it("reads CDATA and numeric references, and takes the encoding from the declaration", async () => {
		const result = await read(
			fb2(
				"<body><section><p><![CDATA[a < b]]> &#8212; &#x48;i</p></section></body>",
			),
		);
		expect(textsOf(result)).toEqual(["a < b — Hi"]);
	});

	it("refuses a .fb2 file that is not FictionBook", async () => {
		expectError(
			await read(utf8("<html><body><p>no</p></body></html>")),
			"unsupported",
		);
		expectError(await read(utf8("just text")), "unsupported");
		expectError(
			await read(Uint8Array.of(0x50, 0x4b, 3, 4, 0, 0)),
			"unsupported",
		);
	});

	it("says empty for a book with no text", async () => {
		expectError(
			await read(fb2("<body><section><empty-line/></section></body>")),
			"empty",
		);
		expectError(await read(fb2("")), "empty");
	});

	it("asks for a codepage when the bytes are not the declared UTF-8", async () => {
		const bytes = utf8("<FictionBook><body><p>xx</p></body></FictionBook>");
		bytes[bytes.indexOf(0x78)] = 0xe0;
		expectError(await read(bytes), "encoding-suspect");
		const picked = await parse(bytes, "book.fb2", {
			encoding: "windows-1251",
		});
		expect(textsOf(picked)).toEqual(["аx"]);
	});
});

describe("fb2: told by its bytes", () => {
	const book = fb2("<body><section><p>Body text.</p></section></body>");

	it("finds the root after a BOM, comments and a DOCTYPE, under any name", async () => {
		const prolog =
			'<?xml version="1.0"?>\n<!-- saved by a converter -->\n<?xml-stylesheet href="a.css"?>\n<!DOCTYPE FictionBook [<!ENTITY a "b">]>\n';
		const body = `<fb:FictionBook xmlns:fb="${NS}"><fb:body><fb:section><fb:p>Body text.</fb:p></fb:section></fb:body></fb:FictionBook>`;
		const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(prolog + body)]);
		for (const name of ["book.xml", "book", "book.txt"]) {
			const result = expectSuccess(await parse(withBom, name));
			expect(result.format).toBe("fb2");
			expect(textsOf(result)).toEqual(["Body text."]);
		}
		expect(expectSuccess(await parse(book, "book.html")).format).toBe("fb2");
	});

	it("leaves ordinary XML and HTML to the readers they belong to", async () => {
		const rss = utf8(
			'<?xml version="1.0"?><rss><channel><title>FictionBook news</title><FictionBook>x</FictionBook></channel></rss>',
		);
		expect(expectSuccess(await parse(rss, "feed.xml")).format).toBe("txt");
		const page = utf8(
			"<!DOCTYPE html><html><body><p>About &lt;FictionBook&gt; files.</p></body></html>",
		);
		const html = expectSuccess(await parse(page, "page.html"));
		expect(html.format).toBe("html");
		expect(textsOf(html)).toEqual(["About <FictionBook> files."]);
		const almost = utf8(
			`<?xml version="1.0"?><FictionBookmark xmlns="${NS}"><body><p>x</p></body></FictionBookmark>`,
		);
		expect(expectSuccess(await parse(almost, "a.xml")).format).toBe("txt");
		const unclosed = utf8(`<!-- no end ${"x".repeat(5000)}<FictionBook>`);
		expect(expectSuccess(await parse(unclosed, "a.xml")).format).toBe("txt");
	});
});
