/**
 * MOBI and AZW3 (KF8) to Document blocks, with no DOM, so it runs in a Web Worker. A port of
 * the reading side of foliate-js `mobi.js` (MIT License, Copyright (c) 2022 John Factotum).
 *
 * A Mobipocket book is a Palm database: a list of records. Record 0 holds the headers; the
 * records after it hold the book's HTML, compressed in pieces of 4 KB. A MOBI 6 book is one
 * long HTML document cut at its page breaks. A KF8 book (AZW3) stores each section as a
 * skeleton document and the fragments to insert into it, described by two indexes. A
 * "combined" file holds both copies, and the KF8 one is read. The HTML goes through the HTML
 * reader in book mode, so headings, emphasis and links come out as they do for EPUB.
 *
 * Only text is read: no image, font, style sheet or table of contents record is opened.
 *
 * Every table in the file is untrusted. Record offsets must be in order (so records cannot
 * overlap and be counted many times), each text record may only produce 64 KB, the whole text
 * is capped like the parts of an EPUB (96 MiB, 250 to 1 past 1 MiB, 32 MiB a section), the
 * indexes are capped, and the decompression runs against a clock.
 *
 * Choices that the format leaves open:
 * - DRM: any encryption type other than 0 (1 is the old Mobipocket scheme, 2 the current one)
 *   is `drm`, and so is Amazon's KFX DRM envelope. Nothing is ever decrypted.
 * - Everything before the first `<` of a KF8 section is dropped: some files leave the tail of
 *   a cut XML declaration there.
 * - MOBI 6 writers that turn headings into large bold text (Calibre does) give paragraphs.
 */
import { Parser } from "htmlparser2";
import { clip, scanControls, tidyLine } from "./clean";
import { decodeWindows1252 } from "./cp1252";
import { DRM_MESSAGE } from "./epub";
import { htmlToBlocks } from "./html";
import {
	type Decompress,
	huffDecompressor,
	palmDocRecord,
	storedRecord,
} from "./mobi-compress";
import { type BlockSink, ParseFailure } from "./types";
import { ZIP_LIMITS } from "./zip";

export const MOBI_LIMITS = {
	/** Bytes one text record may produce. The format's record size is 4,096. */
	record: 64 * 1024,
	/** Bytes of text in the book, as for the parts of an EPUB or Word package. */
	text: ZIP_LIMITS.inflatedTotal,
	ratio: ZIP_LIMITS.ratio,
	ratioFloor: ZIP_LIMITS.ratioFloor,
	/** Bytes of one section, as for an EPUB chapter. */
	section: 32 * 1024 * 1024,
	/** Entries in one KF8 index. Real books have a few thousand. */
	indexEntries: 200_000,
} as const;

const NONE = 0xffffffff;
const COMPRESSION_NONE = 1;
const COMPRESSION_PALMDOC = 2;
const COMPRESSION_HUFF = 17480;
const UTF8_CODEPAGE = 65001;
const EXTH_BOUNDARY = 121;
const EXTH_TITLE = 503;
const EXTH_LANGUAGE = 524;
const MAX_TITLE = 200;
const MAX_TITLE_SOURCE = 4000;
const MAX_TAGS = 32;
const MAX_TAG_VALUES = 32;
/** MOBI 6 sections smaller than this are read together with the next one. */
const MIN_CHUNK = 4096;

const PAGE_BREAK = /<\s*(?:mbp:)?pagebreak[^<>]*>/gi;

export type MobiMeta = {
	title: string | null;
	language: string | null;
	format: "mobi" | "azw3";
};

const unsupported = (why = "This book is damaged."): ParseFailure =>
	new ParseFailure("unsupported", why);

const tooBig = (why = "This book is too large for Speeedy to open.") =>
	new ParseFailure("too-big", why);

export const drmFailure = (): ParseFailure =>
	new ParseFailure("drm", DRM_MESSAGE);

const startsAt = (bytes: Uint8Array, at: number, text: string): boolean => {
	if (at < 0 || at + text.length > bytes.length) return false;
	for (let i = 0; i < text.length; i++) {
		if (bytes[at + i] !== text.charCodeAt(i)) return false;
	}
	return true;
};

/**
 * A Palm database of the Mobipocket kind: `BOOKMOBI` at byte 60 and, before it, a book name
 * that ends in a NUL within its 32 bytes (a text file with those letters there has none).
 */
export function isMobi(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 78 &&
		startsAt(bytes, 60, "BOOKMOBI") &&
		bytes.subarray(0, 32).includes(0)
	);
}

/** Amazon's DRM envelope around a KFX book (`\xeaDRMION\xee`, as Calibre tells it). */
export function isKfxDrm(bytes: Uint8Array): boolean {
	return bytes[0] === 0xea && startsAt(bytes, 1, "DRMION") && bytes[7] === 0xee;
}

const u16 = (bytes: Uint8Array, at: number): number =>
	at + 2 <= bytes.length
		? ((bytes[at] as number) << 8) | (bytes[at + 1] as number)
		: 0;

const u32 = (bytes: Uint8Array, at: number, missing = 0): number =>
	at + 4 <= bytes.length
		? u16(bytes, at) * 0x10000 + u16(bytes, at + 2)
		: missing;

type Database = { count: number; record: (index: number) => Uint8Array };

function openDatabase(bytes: Uint8Array): Database {
	const count = u16(bytes, 76);
	if (count === 0 || 78 + count * 8 > bytes.length) throw unsupported();
	const offsets = new Array<number>(count + 1);
	let last = 0;
	for (let i = 0; i < count; i++) {
		const offset = u32(bytes, 78 + i * 8);
		// In order and inside the file, so no two records share a byte.
		if (offset < last || offset > bytes.length) throw unsupported();
		offsets[i] = offset;
		last = offset;
	}
	offsets[count] = bytes.length;
	return {
		count,
		record(index) {
			if (!Number.isInteger(index) || index < 0 || index >= count) {
				throw unsupported();
			}
			return bytes.subarray(offsets[index], offsets[index + 1]);
		},
	};
}

type Header = {
	compression: number;
	textRecords: number;
	utf8: boolean;
	version: number;
	trailing: number;
	huff: number;
	huffCount: number;
	skeleton: number;
	fragment: number;
	boundary: number;
	title: Uint8Array;
	language: string | null;
};

function decodeText(bytes: Uint8Array, utf8: boolean): string {
	return utf8
		? new TextDecoder("utf-8").decode(bytes)
		: decodeWindows1252(bytes);
}

/** A title as plain text: some writers leave `&amp;` and the like in it. */
function decodeEntities(raw: string): string {
	let out = "";
	const parser = new Parser(
		{
			ontext(data) {
				out += data;
			},
		},
		{ decodeEntities: true },
	);
	// With every `<` escaped the whole title is one run of text.
	parser.end(raw.replaceAll("<", "&lt;"));
	return out;
}

/** Read record 0 (or the record that heads the KF8 copy). Encrypted books stop here. */
function readHeader(record: Uint8Array): Header {
	if (!startsAt(record, 16, "MOBI")) {
		throw unsupported("This file is not a MOBI or AZW3 book.");
	}
	if (u16(record, 12) !== 0) throw drmFailure();
	const length = u32(record, 20);
	const version = u32(record, 36);
	const utf8 = u32(record, 28) === UTF8_CODEPAGE;
	const nameAt = u32(record, 84);
	const nameLength = Math.min(u32(record, 88), MAX_TITLE_SOURCE);
	const header: Header = {
		compression: u16(record, 0),
		textRecords: u16(record, 8),
		utf8,
		version,
		// Older or shorter headers have no trailing-data flags, whatever those bytes hold.
		// Calibre (ebooks/mobi/reader/headers.py) reads them from a header of any length
		// from 0xE4 up, for version 5 and later.
		trailing: length >= 0xe4 && version >= 5 ? u16(record, 0xf2) : 0,
		huff: u32(record, 112),
		huffCount: u32(record, 116),
		skeleton: version >= 8 ? u32(record, 252, NONE) : NONE,
		fragment: version >= 8 ? u32(record, 248, NONE) : NONE,
		boundary: NONE,
		title: record.subarray(nameAt, nameAt + nameLength),
		language: null,
	};
	const exth = 16 + length;
	if ((u32(record, 128) & 0x40) !== 0 && startsAt(record, exth, "EXTH")) {
		const count = u32(record, exth + 8);
		let at = exth + 12;
		for (let i = 0; i < count; i++) {
			const type = u32(record, at);
			const size = u32(record, at + 4);
			if (size < 8 || at + size > record.length) break;
			const data = record.subarray(at + 8, at + size);
			if (type === EXTH_BOUNDARY && data.length === 4) {
				header.boundary = u32(data, 0);
			} else if (type === EXTH_TITLE) {
				header.title = data.subarray(0, MAX_TITLE_SOURCE);
			} else if (type === EXTH_LANGUAGE) {
				header.language ??= decodeText(data.subarray(0, 40), utf8);
			}
			at += size;
		}
	}
	return header;
}

/** The length of a number written backwards from `end`, as the trailing entries store it. */
function trailingSize(data: Uint8Array, end: number): number {
	let value = 0;
	for (let i = Math.max(0, end - 4); i < end; i++) {
		const byte = data[i] as number;
		if (byte & 0x80) value = 0;
		value = (value << 7) | (byte & 0x7f);
	}
	return value;
}

/** Cut the extra entries off the end of a text record before it is decompressed. */
function trimRecord(data: Uint8Array, flags: number): Uint8Array {
	let end = data.length;
	for (let rest = flags >>> 1; rest > 0; rest >>>= 1) {
		if (rest & 1) end = Math.max(0, end - trailingSize(data, end));
	}
	// Bytes that finish a character cut by the record boundary; the next record repeats them.
	if (flags & 1 && end > 0) {
		end = Math.max(0, end - (((data[end - 1] as number) & 3) + 1));
	}
	return data.subarray(0, end);
}

function decompressorFor(
	database: Database,
	start: number,
	header: Header,
	check: () => void,
): Decompress {
	if (header.compression === COMPRESSION_NONE) return storedRecord;
	if (header.compression === COMPRESSION_PALMDOC) return palmDocRecord;
	if (header.compression !== COMPRESSION_HUFF) {
		throw unsupported("This book uses a compression Speeedy cannot read.");
	}
	const first = start + header.huff;
	const count = header.huffCount;
	if (count < 1 || first + count > database.count) throw unsupported();
	const dictionaries = function* () {
		for (let i = 1; i < count; i++) yield database.record(first + i);
	};
	return huffDecompressor(database.record(first), dictionaries(), check);
}

/** All the text records, decompressed and joined, within the size and ratio limits. */
function readText(
	database: Database,
	start: number,
	header: Header,
	check: () => void,
): Uint8Array {
	const count = header.textRecords;
	if (count > database.count - start - 1) throw unsupported();
	const decompress = decompressorFor(database, start, header, check);
	const scratch = new Uint8Array(MOBI_LIMITS.record);
	const chunks: Uint8Array[] = [];
	let total = 0;
	let compressed = 0;
	for (let i = 1; i <= count; i++) {
		check();
		const data = trimRecord(database.record(start + i), header.trailing);
		compressed += data.length;
		const length = decompress(data, scratch);
		total += length;
		if (
			total > MOBI_LIMITS.text ||
			total > Math.max(MOBI_LIMITS.ratioFloor, compressed * MOBI_LIMITS.ratio)
		) {
			throw tooBig();
		}
		chunks.push(scratch.slice(0, length));
	}
	const out = new Uint8Array(total);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	return out;
}

// ---------------------------------------------------------------------------------------
// KF8 indexes
// ---------------------------------------------------------------------------------------

type IndexEntry = { name: string; tags: Map<number, number[]> };

function varLen(data: Uint8Array, at: number): [value: number, length: number] {
	let value = 0;
	let length = 0;
	for (let i = at; i < at + 4 && i < data.length; i++) {
		const byte = data[i] as number;
		value = (value << 7) | (byte & 0x7f);
		length++;
		if (byte & 0x80) break;
	}
	return [value, length];
}

function bitCount(value: number): number {
	let count = 0;
	for (let rest = value; rest > 0; rest >>>= 1) count += rest & 1;
	return count;
}

type TagDef = { tag: number; perEntry: number; mask: number; end: number };

function readEntry(
	record: Uint8Array,
	offset: number,
	defs: TagDef[],
	controlBytes: number,
): IndexEntry {
	const nameLength = record[offset] ?? 0;
	let name = "";
	for (let i = 0; i < nameLength; i++) {
		name += String.fromCharCode(record[offset + 1 + i] ?? 0);
	}
	const controlAt = offset + 1 + nameLength;
	let at = controlAt + controlBytes;
	let control = 0;
	const present: { tag: number; groups: number; bytes: number; per: number }[] =
		[];
	for (const def of defs) {
		if (def.end & 1) {
			control++;
			continue;
		}
		const value = (record[controlAt + control] ?? 0) & def.mask;
		if (value === 0) continue;
		const found = { tag: def.tag, groups: 0, bytes: 0, per: def.perEntry };
		if (value !== def.mask) {
			let shift = 0;
			while (((def.mask >> shift) & 1) === 0) shift++;
			found.groups = value >> shift;
		} else if (bitCount(def.mask) > 1) {
			const [bytes, length] = varLen(record, at);
			found.bytes = bytes;
			at += length;
		} else {
			found.groups = 1;
		}
		present.push(found);
	}
	const tags = new Map<number, number[]>();
	for (const { tag, groups, bytes, per } of present) {
		const values: number[] = [];
		const wanted = groups > 0 ? groups * per : MAX_TAG_VALUES;
		const stop = groups > 0 ? record.length : at + bytes;
		while (at < stop && values.length < Math.min(wanted, MAX_TAG_VALUES)) {
			const [value, length] = varLen(record, at);
			if (length === 0) break;
			values.push(value);
			at += length;
		}
		// Only the skeleton's fragment count (1) and the positions (6) are used.
		if (tag === 1 || tag === 6) tags.set(tag, values);
	}
	return { name, tags };
}

function readIndex(
	database: Database,
	first: number,
	check: () => void,
): IndexEntry[] {
	const main = database.record(first);
	if (!startsAt(main, 0, "INDX")) throw unsupported();
	const records = u32(main, 24);
	const tagx = main.subarray(u32(main, 4, main.length));
	if (!startsAt(tagx, 0, "TAGX")) throw unsupported();
	const tagCount = Math.floor((u32(tagx, 4) - 12) / 4);
	if (tagCount < 0 || tagCount > MAX_TAGS || 12 + tagCount * 4 > tagx.length) {
		throw unsupported();
	}
	const controlBytes = u32(tagx, 8);
	const defs: TagDef[] = [];
	for (let i = 0; i < tagCount; i++) {
		const at = 12 + i * 4;
		defs.push({
			tag: tagx[at] as number,
			perEntry: tagx[at + 1] as number,
			mask: tagx[at + 2] as number,
			end: tagx[at + 3] as number,
		});
	}
	if (records > database.count - first - 1) throw unsupported();
	const entries: IndexEntry[] = [];
	for (let i = 1; i <= records; i++) {
		check();
		const record = database.record(first + i);
		if (!startsAt(record, 0, "INDX")) throw unsupported();
		const table = u32(record, 20);
		const count = u32(record, 24);
		if (table + 4 + count * 2 > record.length) throw unsupported();
		if (entries.length + count > MOBI_LIMITS.indexEntries) throw tooBig();
		for (let j = 0; j < count; j++) {
			if ((j & 0x3ff) === 0x3ff) check();
			const offset = u16(record, table + 4 + j * 2);
			entries.push(readEntry(record, offset, defs, controlBytes));
		}
	}
	return entries;
}

// ---------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------

/** Reads sections into blocks, skipping any that look like binary data. */
class Sections {
	readable = 0;
	private readonly sink: BlockSink;
	private readonly utf8: boolean;

	constructor(sink: BlockSink, utf8: boolean) {
		this.sink = sink;
		this.utf8 = utf8;
	}

	text(html: string): void {
		const { controls } = scanControls(html);
		if (controls >= 4 && controls / Math.max(html.length, 1) > 0.1) return;
		this.readable++;
		htmlToBlocks(html, this.sink, { book: true });
	}

	/** A KF8 section: everything before its first tag is dropped. */
	kf8(bytes: Uint8Array): void {
		const html = decodeText(bytes, this.utf8);
		const first = html.indexOf("<");
		this.text(first < 0 ? "" : html.slice(first));
	}
}

/** MOBI 6: one HTML document, read section by section between its page breaks. */
function readMobi6(text: string, sections: Sections, check: () => void): void {
	const breaks = new RegExp(PAGE_BREAK);
	let held = "";
	let from = 0;
	const flush = (): void => {
		if (held.length > MOBI_LIMITS.section) throw tooBig();
		check();
		sections.text(held);
		held = "";
	};
	for (let found = breaks.exec(text); found; found = breaks.exec(text)) {
		held += `${text.slice(from, found.index)}<hr>`;
		from = breaks.lastIndex;
		if (held.length >= MIN_CHUNK) flush();
	}
	held += text.slice(from);
	flush();
}

/**
 * Put a section back together: the skeleton, then each fragment inserted at its position in
 * the document built so far. A gap buffer moves only the bytes between two insert positions,
 * and the bytes moved are capped, so fragments that jump back and forth cost a bounded amount.
 */
function assemble(
	raw: Uint8Array,
	skeletonLength: number,
	start: number,
	fragments: { insert: number; offset: number; length: number }[],
	budget: { moved: number; readonly max: number },
): Uint8Array {
	const size = raw.length;
	const out = new Uint8Array(size);
	// The built document is out[0, gap) followed by out[tail, size).
	let gap = 0;
	let tail = size - skeletonLength;
	out.set(raw.subarray(0, skeletonLength), tail);
	for (const fragment of fragments) {
		const from = skeletonLength + fragment.offset;
		if (from + fragment.length > size) throw unsupported();
		const filled = gap + (size - tail);
		const at = Math.max(0, Math.min(fragment.insert - start, filled));
		budget.moved += Math.abs(at - gap);
		if (budget.moved > budget.max) throw tooBig();
		if (at < gap) {
			tail -= gap - at;
			out.copyWithin(tail, at, gap);
		} else if (at > gap) {
			out.copyWithin(gap, tail, tail + (at - gap));
			tail += at - gap;
		}
		gap = at;
		out.set(raw.subarray(from, from + fragment.length), gap);
		gap += fragment.length;
	}
	return out;
}

function readKf8(
	database: Database,
	start: number,
	header: Header,
	text: Uint8Array,
	sections: Sections,
	check: () => void,
): void {
	if (header.skeleton === NONE || header.fragment === NONE) throw unsupported();
	const skeletons = readIndex(database, start + header.skeleton, check);
	const fragments = readIndex(database, start + header.fragment, check).map(
		({ name, tags }) => {
			const [offset = 0, length = 0] = tags.get(6) ?? [];
			return { insert: Number.parseInt(name, 10) || 0, offset, length };
		},
	);
	// Honest fragments go in in order, so almost nothing is ever moved.
	const budget = { moved: 0, max: text.length * 4 + 16 * 1024 * 1024 };
	let next = 0;
	let built = 0;
	for (const { tags } of skeletons) {
		check();
		const count = tags.get(1)?.[0] ?? 0;
		const [offset, length] = tags.get(6) ?? [];
		if (offset === undefined || length === undefined) throw unsupported();
		const own = fragments.slice(next, next + count);
		next += own.length;
		let size = length;
		for (const fragment of own) size += fragment.length;
		built += size;
		// Sections do not share text, so together they cannot be longer than the text.
		if (offset + size > text.length || built > text.length) {
			throw unsupported();
		}
		if (size > MOBI_LIMITS.section) throw tooBig();
		const raw = text.subarray(offset, offset + size);
		sections.kf8(assemble(raw, length, offset, own, budget));
	}
}

/**
 * Turn MOBI or AZW3 bytes into blocks. Throws `ParseFailure` for a protected, damaged or
 * oversized book; the caller turns that into a typed `ParseError`.
 */
export function mobiToBlocks(
	bytes: Uint8Array,
	sink: BlockSink,
	options: { timeBudgetMs: number },
): MobiMeta {
	const deadline = performance.now() + options.timeBudgetMs;
	const check = (): void => {
		if (performance.now() > deadline) {
			throw tooBig("This book is taking too long to read, so Speeedy stopped.");
		}
	};
	const database = openDatabase(bytes);
	let header = readHeader(database.record(0));
	let start = 0;
	// A combined file holds a MOBI 6 copy and then a KF8 copy; the second is the better one.
	const boundary = header.boundary;
	if (header.version < 8 && boundary < database.count) {
		const record = database.record(boundary);
		if (startsAt(record, 16, "MOBI") && u32(record, 36) >= 8) {
			header = readHeader(record);
			start = boundary;
		}
	}
	const kf8 = header.version >= 8;
	const text = readText(database, start, header, check);
	const sections = new Sections(sink, header.utf8);
	if (kf8) readKf8(database, start, header, text, sections, check);
	else readMobi6(decodeText(text, header.utf8), sections, check);

	if (sections.readable === 0 && text.length > 0) {
		throw unsupported("This book has no text Speeedy can read.");
	}
	const hasText = sink.blocks.some(
		(block) => block.kind !== "image-placeholder" && block.text !== "",
	);
	if (!hasText) {
		throw new ParseFailure("empty", "There is no text in this file.");
	}
	const title = clip(
		tidyLine(decodeEntities(decodeText(header.title, header.utf8))),
		MAX_TITLE,
	);
	return {
		title: title === "" ? null : title,
		language: header.language,
		format: kf8 ? "azw3" : "mobi",
	};
}
