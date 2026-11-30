import { readFileSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "../src/index";
import { blocksOf, expectError, expectSuccess, textsOf, utf8 } from "./helpers";
import {
	azw3,
	combo,
	huffRecords,
	join,
	mobi6,
	type Phrase,
} from "./mobi-builder";

const fixture = (name: string): Uint8Array =>
	new Uint8Array(
		readFileSync(pathJoin(import.meta.dirname, "fixtures", "mobi", name)),
	);

const page = (body: string): string =>
	`<html><head></head><body>${body}</body></html>`;

describe("mobi: DRM", () => {
	// Synthetic: the encryption field of a DRM-free Calibre book is set, nothing is encrypted
	// and no real DRM is involved. 1 is the old Mobipocket scheme, 2 the current one.
	const withEncryption = (name: string, value: number): Uint8Array => {
		const copy = fixture(name).slice();
		const view = new DataView(copy.buffer);
		view.setUint16(view.getUint32(78) + 12, value);
		return copy;
	};

	it.each([1, 2])("reports encryption type %i as drm", async (value) => {
		expectError(
			await parse(withEncryption("calibre.mobi", value), "book.mobi"),
			"drm",
		);
		expectError(
			await parse(withEncryption("calibre.azw3", value), "book.azw3"),
			"drm",
		);
	});

	it("reports a protected KF8 part inside a combined file as drm", async () => {
		const file = combo(page("<p>old copy</p>"), { encryption: 2 });
		expectError(await parse(file, "book.mobi"), "drm");
	});

	it("reports an Amazon KFX DRM envelope as drm", async () => {
		const envelope = Uint8Array.of(
			0xea,
			0x44,
			0x52,
			0x4d,
			0x49,
			0x4f,
			0x4e,
			0xee,
			1,
			2,
			3,
			4,
		);
		expectError(await parse(envelope, "book.azw"), "drm");
	});
});

describe("mobi: reading", () => {
	it("reads a Mobipocket book with PalmDOC compression, headings and entities", async () => {
		const file = mobi6({
			compression: 2,
			html: page(
				"<h1>One</h1><p>Fish &amp; chips &mdash; caf&eacute;.</p><mbp:pagebreak/><h2>Two</h2><p><i>Slow</i> tide.</p>",
			),
		});
		const result = expectSuccess(await parse(file, "book.mobi"));
		expect(result.format).toBe("mobi");
		expect(result.title).toBe("Built Book");
		expect(result.document.blocks).toEqual([
			{ kind: "heading", level: 1, text: "One", spans: [] },
			{ kind: "paragraph", text: "Fish & chips — café.", spans: [] },
			{ kind: "heading", level: 2, text: "Two", spans: [] },
			{
				kind: "paragraph",
				text: "Slow tide.",
				spans: [{ kind: "emphasis", start: 0, end: 4 }],
			},
		]);
	});

	it("takes the title and language from the EXTH records", async () => {
		const file = mobi6({
			html: page("<p>Merhaba dünya.</p>"),
			exth: [
				[503, "The Tide &amp; the Lamp"],
				[524, "tr"],
			],
		});
		const result = expectSuccess(await parse(file, "book.mobi"));
		expect(result.title).toBe("The Tide & the Lamp");
		expect(result.language).toEqual({ code: "tr", source: "metadata" });
	});

	it("reads Windows-1252 text and drops the trailing bytes of each record", async () => {
		// The file is Windows-1252, so each character here is one byte.
		const html = Uint8Array.from(page("<p>caf\u00e9\u0097end</p>"), (c) =>
			c.charCodeAt(0),
		);
		const file = mobi6({ html, codepage: 1252, trailingFlags: 1 });
		expect(textsOf(await parse(file, "book.mobi"))).toEqual(["café—end"]);
	});

	it("reads text split across several records, with a character on the boundary", async () => {
		const filler = "word ".repeat(2000);
		const file = mobi6({
			compression: 2,
			html: page(`<p>${filler}İstanbul</p>`),
		});
		const [text] = textsOf(await parse(file, "book.mobi"));
		expect(text).toBe(`${filler}İstanbul`);
	});

	it("reads HUFF/CDIC compressed text, including phrases built from other phrases", async () => {
		const phrases = new Map<number, Phrase>([
			[1, { data: utf8("lamp "), literal: true }],
			// Phrase for byte 2 is itself compressed: two copies of byte 1.
			[2, { data: Uint8Array.of(1, 1), literal: false }],
		]);
		const records = [
			join(utf8("<html><body><p>"), Uint8Array.of(2, 2), utf8("end</p>")),
		];
		const file = mobi6({
			compression: 17480,
			records,
			extra: huffRecords(phrases),
		});
		expect(textsOf(await parse(file, "book.mobi"))).toEqual([
			"lamp lamp lamp lamp end",
		]);
	});

	it("is recognised by its bytes, whatever the file is called", async () => {
		const file = mobi6({ html: page("<p>Found by content.</p>") });
		for (const name of ["book.prc", "book", "book.txt", "book.azw"]) {
			const result = expectSuccess(await parse(file, name));
			expect(result.format, name).toBe("mobi");
		}
	});

	it("refuses a file named like a Kindle book that is not one", async () => {
		for (const name of ["a.mobi", "a.azw", "a.azw3", "a.prc"]) {
			expectError(
				await parse(utf8("just some text, long enough to look at"), name),
				"unsupported",
			);
		}
		// An older plain PalmDOC database is not a Mobipocket book.
		expectError(
			await parse(mobi6({ ident: "TEXtREAd" }), "a.mobi"),
			"unsupported",
		);
	});

	it("says empty for a book with no text", async () => {
		expectError(
			await parse(mobi6({ html: page("<p> </p>") }), "book.mobi"),
			"empty",
		);
	});
});

describe("azw3", () => {
	const shell = "<html><head><title>x</title></head><body></body></html>";
	const body = shell.indexOf("</body>");

	it("puts the fragments back into their skeletons, section by section", async () => {
		const first = "<h1>Chapter one</h1><p>The first part.</p>";
		const file = azw3({
			sections: [
				{
					skeleton: shell,
					fragments: [
						{ at: body, text: first },
						{ at: body + first.length, text: "<p>The second part.</p>" },
					],
				},
				{
					skeleton: shell,
					fragments: [{ at: body, text: "<h2>Chapter two</h2>" }],
				},
			],
		});
		const result = expectSuccess(await parse(file, "book.azw3"));
		expect(result.format).toBe("azw3");
		expect(textsOf(result)).toEqual([
			"Chapter one",
			"The first part.",
			"The second part.",
			"Chapter two",
		]);
		expect(blocksOf(result).map((b) => b.kind)).toEqual([
			"heading",
			"paragraph",
			"paragraph",
			"heading",
		]);
	});

	it("inserts a fragment inside an earlier one", async () => {
		const outer = "<div><p>before</p><p>after</p></div>";
		const file = azw3({
			sections: [
				{
					skeleton: shell,
					fragments: [
						{ at: body, text: outer },
						{ at: body + outer.indexOf("<p>after"), text: "<p>middle</p>" },
					],
				},
			],
		});
		expect(textsOf(await parse(file, "book.azw3"))).toEqual([
			"before",
			"middle",
			"after",
		]);
	});

	it("drops everything before the first < of a section", async () => {
		const file = azw3({
			sections: [
				{
					skeleton:
						'version="1.0" encoding="UTF-8"?>\n<html><body><p>Only this.</p></body></html>',
				},
			],
		});
		expect(textsOf(await parse(file, "book.azw3"))).toEqual(["Only this."]);
	});

	it("reads the KF8 copy of a combined MOBI and KF8 file", async () => {
		const file = combo(page("<p>the old copy</p>"), {
			sections: [{ skeleton: "<html><body><p>the new copy</p></body></html>" }],
		});
		const result = expectSuccess(await parse(file, "book.mobi"));
		expect(result.format).toBe("azw3");
		expect(textsOf(result)).toEqual(["the new copy"]);
	});

	it("keeps no link or image address from inside the book", async () => {
		const file = azw3({
			sections: [
				{
					skeleton:
						'<html><body><p><a href="kindle:pos:fid:0001:off:0000000000">jump</a> <a href="https://example.org/">out</a></p><img src="kindle:embed:0001?mime=image/jpg" alt="A lamp"/></body></html>',
				},
			],
		});
		const [paragraph, image] = blocksOf(await parse(file, "book.azw3"));
		expect(paragraph).toMatchObject({
			text: "jump out",
			spans: [{ kind: "link", href: "https://example.org/" }],
		});
		expect(image).toEqual({ kind: "image-placeholder", alt: "A lamp" });
	});
});
