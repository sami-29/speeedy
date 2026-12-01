/**
 * A small MOBI and KF8 (AZW3) writer for tests. Real books are in the corpus; this builds the
 * shapes no honest tool would write (lying tables, bombs) and the ones Calibre does not make
 * (HUFF/CDIC compression, combined MOBI and KF8 files).
 *
 * The layout follows what the parser reads: a Palm database of records, record 0 holding the
 * PalmDOC, MOBI and EXTH headers, then the text records, and for KF8 the index records that
 * say how skeletons and fragments fit together.
 */

export const NONE = 0xffffffff;

export const bytes = (value: string | Uint8Array): Uint8Array =>
	typeof value === "string" ? new TextEncoder().encode(value) : value;

export const join = (...parts: Uint8Array[]): Uint8Array => {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
};

const ascii = (value: string): Uint8Array =>
	Uint8Array.from(value, (c) => c.charCodeAt(0) & 0xff);

const u16 = (value: number): Uint8Array =>
	Uint8Array.of((value >>> 8) & 0xff, value & 0xff);

export const u32 = (value: number): Uint8Array =>
	Uint8Array.of(
		(value >>> 24) & 0xff,
		(value >>> 16) & 0xff,
		(value >>> 8) & 0xff,
		value & 0xff,
	);

/** A Palm database. `offsets` overrides the real record offsets, to lie about them. */
export function pdb(
	records: Uint8Array[],
	options: {
		offsets?: (real: number[]) => number[];
		count?: number;
		ident?: string;
		name?: string;
	} = {},
): Uint8Array {
	const head = new Uint8Array(78);
	head.set(ascii(options.name ?? "Test_book").subarray(0, 31), 0);
	head.set(ascii(options.ident ?? "BOOKMOBI"), 60);
	head.set(u16(options.count ?? records.length), 76);
	let offset = 78 + records.length * 8 + 2;
	const real = records.map((record) => {
		const at = offset;
		offset += record.length;
		return at;
	});
	const offsets = options.offsets?.(real) ?? real;
	const table = join(
		...offsets.map((at, index) => join(u32(at), u32(index * 2))),
	);
	return join(head, table, new Uint8Array(2), ...records);
}

export type HeaderOptions = {
	compression?: number;
	textLength?: number;
	textRecords?: number;
	encryption?: number;
	codepage?: number;
	version?: number;
	/** The long name stored after the headers. */
	fullName?: string;
	/** EXTH records as [type, value]. */
	exth?: [number, string | Uint8Array][];
	trailingFlags?: number;
	huff?: number;
	huffCount?: number;
	frag?: number;
	skel?: number;
	headerLength?: number;
};

/** Record 0: PalmDOC header, MOBI header, EXTH and the full name. */
export function record0(options: HeaderOptions = {}): Uint8Array {
	const version = options.version ?? 6;
	const length = options.headerLength ?? (version >= 8 ? 264 : 232);
	const head = new Uint8Array(16 + length);
	const view = new DataView(head.buffer);
	view.setUint16(0, options.compression ?? 1);
	view.setUint32(4, options.textLength ?? 0);
	view.setUint16(8, options.textRecords ?? 1);
	view.setUint16(10, 4096);
	view.setUint16(12, options.encryption ?? 0);
	head.set(ascii("MOBI"), 16);
	view.setUint32(20, length);
	view.setUint32(24, 2);
	view.setUint32(28, options.codepage ?? 65001);
	view.setUint32(36, version);
	view.setUint32(108, NONE);
	view.setUint32(112, options.huff ?? 0);
	view.setUint32(116, options.huffCount ?? 0);
	if (head.length >= 244) view.setUint16(242, options.trailingFlags ?? 0);
	if (head.length >= 248) view.setUint32(244, NONE);
	if (version >= 8 && head.length >= 264) {
		view.setUint32(192, NONE);
		view.setUint32(248, options.frag ?? NONE);
		view.setUint32(252, options.skel ?? NONE);
		view.setUint32(260, NONE);
	}

	let exth: Uint8Array = new Uint8Array(0);
	if (options.exth) {
		const entries = options.exth.map(([type, value]) =>
			join(u32(type), u32(bytes(value).length + 8), bytes(value)),
		);
		const size = entries.reduce((n, e) => n + e.length, 12);
		exth = join(ascii("EXTH"), u32(size), u32(entries.length), ...entries);
		view.setUint32(128, 0x40);
	}
	const name = bytes(options.fullName ?? "Built Book");
	view.setUint32(84, head.length + exth.length);
	view.setUint32(88, name.length);
	return join(head, exth, name, new Uint8Array(2));
}

/** PalmDOC "compression" that only uses literals, which every decoder must read. */
export function palmDocLiterals(data: Uint8Array): Uint8Array {
	const out: number[] = [];
	for (let i = 0; i < data.length; ) {
		const byte = data[i] as number;
		if (byte === 0 || (byte >= 9 && byte <= 0x7f)) {
			out.push(byte);
			i++;
		} else {
			const chunk = data.subarray(i, i + 8);
			out.push(chunk.length, ...chunk);
			i += chunk.length;
		}
	}
	return Uint8Array.from(out);
}

export type Phrase = { data: Uint8Array; literal: boolean };

/**
 * HUFF and CDIC records using 8-bit codes: a data byte `b` stands for phrase `255 - b`.
 * Without `phrases`, phrase `255 - c` is the single byte `c`, so any text is its own code.
 */
export function huffRecords(
	override: ReadonlyMap<number, Phrase> = new Map(),
): Uint8Array[] {
	const huff = new Uint8Array(24 + 256 * 4 + 64 * 4);
	huff.set(ascii("HUFF"), 0);
	const view = new DataView(huff.buffer);
	view.setUint32(4, 24);
	view.setUint32(8, 24);
	view.setUint32(12, 24 + 256 * 4);
	for (let i = 0; i < 256; i++) view.setUint32(24 + i * 4, (255 << 8) | 0x88);

	const entries: Uint8Array[] = [];
	for (let index = 0; index < 256; index++) {
		const phrase = override.get(255 - index) ?? {
			data: Uint8Array.of(255 - index),
			literal: true,
		};
		entries.push(
			join(
				u16(phrase.data.length | (phrase.literal ? 0x8000 : 0)),
				phrase.data,
			),
		);
	}
	let at = 256 * 2;
	const offsets = entries.map((entry) => {
		const offset = at;
		at += entry.length;
		return u16(offset);
	});
	const cdic = join(
		ascii("CDIC"),
		u32(16),
		u32(256),
		u32(8),
		...offsets,
		...entries,
	);
	return [huff, cdic];
}

export type MobiOptions = HeaderOptions & {
	html?: string | Uint8Array;
	/** The stored text records, as they are (already compressed). */
	records?: Uint8Array[];
	/** Records after the text records, for example HUFF and CDIC. */
	extra?: Uint8Array[];
	ident?: string;
};

const CHUNK = 4096;

function split(data: Uint8Array): Uint8Array[] {
	const out: Uint8Array[] = [];
	for (let at = 0; at < data.length; at += CHUNK) {
		out.push(data.subarray(at, at + CHUNK));
	}
	return out.length > 0 ? out : [new Uint8Array(0)];
}

function textRecordsFor(
	data: Uint8Array,
	compression: number,
	trailingFlags: number,
): Uint8Array[] {
	return split(data).map((chunk) => {
		const body = compression === 2 ? palmDocLiterals(chunk) : chunk;
		// A multibyte-overlap trailer with nothing to carry over is the single byte 0.
		return trailingFlags & 1 ? join(body, Uint8Array.of(0)) : body;
	});
}

/** A MOBI 6 book. The text records follow record 0, then any extra records. */
export function mobi6(options: MobiOptions = {}): Uint8Array {
	const compression = options.compression ?? 1;
	const data = bytes(options.html ?? "<html><body><p>Hello</p></body></html>");
	const records =
		options.records ??
		textRecordsFor(data, compression, options.trailingFlags ?? 0);
	const extra = options.extra ?? (compression === 17480 ? huffRecords() : []);
	const header = record0({
		textLength: data.length,
		textRecords: records.length,
		huff: compression === 17480 ? 1 + records.length : 0,
		huffCount: compression === 17480 ? extra.length : 0,
		...options,
	});
	return pdb([header, ...records, ...extra], { ident: options.ident });
}

/** One KF8 section: a skeleton document and the pieces to insert into it. */
export type Section = {
	skeleton: string;
	/** `at` is the byte position in the assembled section where the piece goes. */
	fragments?: { at: number; text: string }[];
};

/** A forward variable-length number: seven bits a byte, the high bit on the last one. */
export function varLen(value: number): number[] {
	const out = [(value & 0x7f) | 0x80];
	for (let rest = value >>> 7; rest > 0; rest >>>= 7) out.unshift(rest & 0x7f);
	return out;
}

export type IndexEntry = { name: string; control: number; values: number[] };

/** The two records of an index: the header with its TAGX table, and the entries. */
export function index(
	tags: [number, number, number, number][],
	entries: IndexEntry[],
): Uint8Array[] {
	const HEADER = 192;
	const header = (idxt: number, count: number): Uint8Array => {
		const out = new Uint8Array(HEADER);
		out.set(ascii("INDX"), 0);
		const view = new DataView(out.buffer);
		view.setUint32(4, HEADER);
		view.setUint32(20, idxt);
		view.setUint32(24, count);
		view.setUint32(28, 65001);
		return out;
	};
	const tagx = join(
		ascii("TAGX"),
		u32(12 + (tags.length + 1) * 4),
		u32(1),
		...tags.map((tag) => Uint8Array.from(tag)),
		Uint8Array.of(0, 0, 0, 1),
	);
	let at = HEADER;
	const offsets: number[] = [];
	const bodies = entries.map((entry) => {
		const body = join(
			Uint8Array.of(entry.name.length),
			ascii(entry.name),
			Uint8Array.of(entry.control),
			Uint8Array.from(entry.values.flatMap(varLen)),
		);
		offsets.push(at);
		at += body.length;
		return body;
	});
	const idxt = join(ascii("IDXT"), ...offsets.map(u16));
	return [
		join(header(0, 1), tagx),
		join(header(at, entries.length), ...bodies, idxt),
	];
}

const SKELETON_TAGS: [number, number, number, number][] = [
	[1, 1, 0x03, 0],
	[6, 2, 0x0c, 0],
];
const FRAGMENT_TAGS: [number, number, number, number][] = [[6, 2, 0x01, 0]];

/** Lay out sections as KF8 stores them and write the two indexes that describe them. */
export function kf8Parts(sections: Section[]): {
	text: Uint8Array;
	skeleton: Uint8Array[];
	fragment: Uint8Array[];
} {
	const flow: Uint8Array[] = [];
	const skeletons: IndexEntry[] = [];
	const fragments: IndexEntry[] = [];
	let offset = 0;
	for (const [number, section] of sections.entries()) {
		const skeleton = bytes(section.skeleton);
		const pieces = section.fragments ?? [];
		const start = offset;
		flow.push(skeleton);
		offset += skeleton.length;
		let within = 0;
		for (const piece of pieces) {
			const data = bytes(piece.text);
			flow.push(data);
			offset += data.length;
			fragments.push({
				name: String(start + piece.at),
				control: 0x01,
				values: [within, data.length],
			});
			within += data.length;
		}
		skeletons.push({
			name: `SKEL${number}`,
			control: 0x05,
			values: [pieces.length, start, skeleton.length],
		});
	}
	return {
		text: join(...flow),
		skeleton: index(SKELETON_TAGS, skeletons),
		fragment: index(FRAGMENT_TAGS, fragments),
	};
}

export type Kf8Options = HeaderOptions & {
	sections?: Section[];
};

/** The records of a KF8 book, numbered from its own record 0. */
export function kf8Records(options: Kf8Options = {}): Uint8Array[] {
	const compression = options.compression ?? 1;
	const parts = kf8Parts(
		options.sections ?? [
			{ skeleton: "<html><body><p>Hello</p></body></html>" },
		],
	);
	const records = textRecordsFor(parts.text, compression, 0);
	const skel = 1 + records.length;
	const header = record0({
		version: 8,
		textLength: parts.text.length,
		textRecords: records.length,
		skel,
		frag: skel + parts.skeleton.length,
		...options,
	});
	return [header, ...records, ...parts.skeleton, ...parts.fragment];
}

export const azw3 = (options: Kf8Options = {}): Uint8Array =>
	pdb(kf8Records(options));

/** A "combo" file: a MOBI 6 copy of the book, a boundary record, then the KF8 copy. */
export function combo(oldHtml: string, options: Kf8Options = {}): Uint8Array {
	const old = bytes(oldHtml);
	const oldRecords = textRecordsFor(old, 1, 0);
	const boundary = 1 + oldRecords.length + 1;
	const header = record0({
		textLength: old.length,
		textRecords: oldRecords.length,
		exth: [[121, u32(boundary)]],
	});
	return pdb([
		header,
		...oldRecords,
		bytes("BOUNDARY"),
		...kf8Records(options),
	]);
}
