/**
 * The two compressions of a Mobipocket text record, PalmDOC and HUFF/CDIC, ported from
 * foliate-js `mobi.js` (MIT License, Copyright (c) 2022 John Factotum) and hardened.
 *
 * Both write into a buffer of a fixed size that the caller owns, so no input can make one
 * record produce more than that: the sizes a file declares are never used to allocate.
 * HUFF/CDIC is a dictionary whose phrases may be built from other phrases, so it also bounds
 * the nesting depth, refuses a phrase that contains itself, and bounds the codes decoded, the
 * memory kept for expanded phrases and the time spent.
 */
import { ParseFailure } from "./types";

export const HUFF_LIMITS = {
	/** Phrases in all the dictionary records of one book. Real books have under 100,000. */
	phrases: 1 << 20,
	/** Phrases built from phrases built from phrases ... */
	depth: 32,
	/** Codes decoded for one book. Every byte of 96 MiB of text could be its own code. */
	codes: 1 << 27,
	/** Bytes kept for phrases already expanded. */
	expanded: 16 * 1024 * 1024,
} as const;

/** How often the clock is read while decoding codes (a power of two, minus one). */
const CLOCK_EVERY = 0xfff;

const damaged = (): ParseFailure =>
	new ParseFailure("unsupported", "This book is damaged.");

const tooBig = (): ParseFailure =>
	new ParseFailure("too-big", "This book is too large for Speeedy to open.");

/** A decompressor writes one record into `out` and returns the number of bytes written. */
export type Decompress = (data: Uint8Array, out: Uint8Array) => number;

export const storedRecord: Decompress = (data, out) => {
	if (data.length > out.length) throw tooBig();
	out.set(data);
	return data.length;
};

export const palmDocRecord: Decompress = (data, out) => {
	const limit = out.length;
	let n = 0;
	for (let i = 0; i < data.length; i++) {
		const byte = data[i] as number;
		if (byte === 0 || (byte >= 0x09 && byte <= 0x7f)) {
			if (n >= limit) throw tooBig();
			out[n++] = byte;
		} else if (byte <= 0x08) {
			// The next one to eight bytes, as they are.
			const run = data.subarray(i + 1, i + 1 + byte);
			if (n + run.length > limit) throw tooBig();
			out.set(run, n);
			n += run.length;
			i += byte;
		} else if (byte <= 0xbf) {
			// A back reference: 11 bits of distance and 3 bits of length.
			if (i + 1 >= data.length) break;
			const pair = (byte << 8) | (data[++i] as number);
			const distance = (pair & 0x3fff) >>> 3;
			const length = (pair & 0x07) + 3;
			if (distance === 0 || distance > n) throw damaged();
			if (n + length > limit) throw tooBig();
			for (let j = 0; j < length; j++, n++)
				out[n] = out[n - distance] as number;
		} else {
			// A space and a letter in one byte.
			if (n + 2 > limit) throw tooBig();
			out[n++] = 0x20;
			out[n++] = byte ^ 0x80;
		}
	}
	return n;
};

type Phrase = {
	data: Uint8Array;
	/** `data` is text. Until then it is more codes. */
	literal: boolean;
	/** This phrase is being expanded: meeting it again means it contains itself. */
	open: boolean;
};

const magicIs = (record: Uint8Array, magic: string): boolean =>
	record.length >= magic.length &&
	[...magic].every((char, i) => record[i] === char.charCodeAt(0));

/** The 32 bits that start at bit `at`, with zeros past the end. */
function bitsAt(data: Uint8Array, at: number): number {
	const byte = at >>> 3;
	const shift = at & 7;
	let bits =
		(((data[byte] ?? 0) << 24) |
			((data[byte + 1] ?? 0) << 16) |
			((data[byte + 2] ?? 0) << 8) |
			(data[byte + 3] ?? 0)) >>>
		0;
	if (shift !== 0) {
		bits = ((bits << shift) | ((data[byte + 4] ?? 0) >>> (8 - shift))) >>> 0;
	}
	return bits;
}

/**
 * Build the HUFF/CDIC decompressor from the HUFF record and its CDIC records. `check` throws
 * when the time for the book has run out.
 */
export function huffDecompressor(
	huff: Uint8Array,
	cdics: Iterable<Uint8Array>,
	check: () => void,
): Decompress {
	if (!magicIs(huff, "HUFF") || huff.length < 16) throw damaged();
	const view = new DataView(huff.buffer, huff.byteOffset, huff.byteLength);
	const first = view.getUint32(8);
	const second = view.getUint32(12);
	if (first + 256 * 4 > huff.length || second + 64 * 4 > huff.length) {
		throw damaged();
	}
	// Indexed by the next byte: code length, whether that length is final, and a code bound.
	const byByte = new Uint32Array(256);
	for (let i = 0; i < 256; i++) byByte[i] = view.getUint32(first + i * 4);
	// Indexed by code length 1 to 32: the smallest and largest code of that length.
	const lowest = new Uint32Array(33);
	const highest = new Uint32Array(33);
	for (let length = 1; length <= 32; length++) {
		lowest[length] = view.getUint32(second + (length - 1) * 8);
		highest[length] = view.getUint32(second + (length - 1) * 8 + 4);
	}

	const phrases: Phrase[] = [];
	for (const record of cdics) {
		check();
		if (!magicIs(record, "CDIC") || record.length < 16) throw damaged();
		const head = new DataView(
			record.buffer,
			record.byteOffset,
			record.byteLength,
		);
		const start = head.getUint32(4);
		const total = head.getUint32(8);
		const bits = head.getUint32(12);
		if (start < 16 || start > record.length || bits > 24) throw damaged();
		const count = Math.min(1 << bits, total - phrases.length);
		if (count <= 0) continue;
		if (phrases.length + count > HUFF_LIMITS.phrases) throw tooBig();
		const body = record.subarray(start);
		if (count * 2 > body.length) throw damaged();
		for (let i = 0; i < count; i++) {
			const offset =
				((body[i * 2] as number) << 8) | (body[i * 2 + 1] as number);
			if (offset + 2 > body.length) throw damaged();
			const word =
				((body[offset] as number) << 8) | (body[offset + 1] as number);
			const length = word & 0x7fff;
			if (offset + 2 + length > body.length) throw damaged();
			phrases.push({
				data: body.subarray(offset + 2, offset + 2 + length),
				literal: (word & 0x8000) !== 0,
				open: false,
			});
		}
	}

	let codes = 0;
	let expanded = 0;

	const expand = (
		data: Uint8Array,
		out: Uint8Array,
		from: number,
		depth: number,
	): number => {
		let n = from;
		const total = data.length * 8;
		for (let at = 0; at < total; ) {
			if ((++codes & CLOCK_EVERY) === 0) {
				check();
				if (codes > HUFF_LIMITS.codes) throw tooBig();
			}
			const bits = bitsAt(data, at);
			const entry = byByte[bits >>> 24] as number;
			let length = entry & 0x1f;
			if (length === 0) throw damaged();
			let bound = entry >>> 8;
			if ((entry & 0x80) === 0) {
				while (
					length <= 32 &&
					bits >>> (32 - length) < (lowest[length] as number)
				) {
					length++;
				}
				if (length > 32) throw damaged();
				bound = highest[length] as number;
			}
			at += length;
			if (at > total) break;
			const phrase = phrases[bound - (bits >>> (32 - length))];
			if (phrase === undefined) throw damaged();
			if (phrase.literal) {
				if (n + phrase.data.length > out.length) throw tooBig();
				out.set(phrase.data, n);
				n += phrase.data.length;
				continue;
			}
			if (phrase.open) throw damaged();
			if (depth >= HUFF_LIMITS.depth) throw tooBig();
			phrase.open = true;
			const end = expand(phrase.data, out, n, depth + 1);
			expanded += end - n;
			if (expanded > HUFF_LIMITS.expanded) throw tooBig();
			// Keep the text, so each phrase is expanded once however often it is used.
			phrase.data = out.slice(n, end);
			phrase.literal = true;
			phrase.open = false;
			n = end;
		}
		return n;
	};

	return (data, out) => {
		check();
		return expand(data, out, 0, 0);
	};
}
