// WCAG 2.2's "general flash and red flash thresholds" (SC 2.3.1), as the e2e flash check and
// .planning/research/word-flash-2026-12-28.md apply them to rendered pixels.
// https://www.w3.org/TR/WCAG22/#dfn-general-flash-and-red-flash-thresholds

import { luminance } from "../src/lib/colour.ts";

type RGB = readonly [number, number, number];

/** A 10 degree visual field: Note 1's 341 x 256 rectangle, read as CSS px. */
export const FIELD = { width: 341, height: 256 } as const;
/** 25% of the field: more flashing than this in it, more than three times a second, fails. */
export const AREA_LIMIT = (FIELD.width * FIELD.height) / 4;
/** A change of 10% or more of the maximum relative luminance. */
const STEP = 0.1;
/** The darker state must be below this for a change to count. */
const DARK_BELOW = 0.8;
/** At most three flashes, six transitions, in any one second. */
const MOST_TRANSITIONS = 6;
const SECOND = 1000;
/** Floating point slack: a change exactly a second after another is in the next second. */
const SLACK = 1e-6;

/**
 * A series' adjacent peaks and valleys (WCAG 2.2 Note 2): a reversal smaller than `turn` is
 * not a peak. Each extreme is the first sample to reach it, so a change ends where its
 * value is first reached, not at the end of a plateau after it.
 */
function peaksAndValleys<S extends { t: number }>(
	samples: readonly S[],
	value: (s: S) => number,
	turn: number,
): S[] {
	const first = samples[0];
	if (!first) return [];
	const extremes: S[] = [];
	let trend = 0;
	let low = first;
	let high = first;
	let candidate = first;
	for (const sample of samples) {
		const v = value(sample);
		if (trend === 0) {
			if (v > value(high)) high = sample;
			if (v < value(low)) low = sample;
			if (value(high) - value(low) >= turn - SLACK) {
				const rising = high.t > low.t;
				extremes.push(rising ? low : high);
				candidate = rising ? high : low;
				trend = rising ? 1 : -1;
			}
		} else if (trend * (v - value(candidate)) > 0) {
			candidate = sample;
		} else if (Math.abs(v - value(candidate)) >= turn - SLACK) {
			extremes.push(candidate);
			candidate = sample;
			trend = -trend;
		}
	}
	if (trend !== 0) extremes.push(candidate);
	return extremes;
}

/**
 * When a point's luminance makes a transition: a change between adjacent peaks and valleys
 * of STEP or more whose darker side is below DARK_BELOW. Small reversals are not peaks.
 * Each transition is timed where it ends.
 */
export function transitionTimes(
	samples: readonly { t: number; l: number }[],
): number[] {
	const extremes = peaksAndValleys(samples, (s) => s.l, STEP);
	const times: number[] = [];
	for (let i = 1; i < extremes.length; i++) {
		const from = extremes[i - 1] as { t: number; l: number };
		const to = extremes[i] as { t: number; l: number };
		if (Math.min(from.l, to.l) < DARK_BELOW) times.push(to.t);
	}
	return times;
}

/** The most transitions in any one-second window. Half of it is flashes. */
export function mostInASecond(times: readonly number[]): number {
	const sorted = [...times].sort((a, b) => a - b);
	let most = 0;
	let start = 0;
	for (let end = 0; end < sorted.length; end++) {
		while (
			(sorted[end] as number) - (sorted[start] as number) >=
			SECOND - SLACK
		)
			start++;
		most = Math.max(most, end - start + 1);
	}
	return most;
}

/** Whether more than three flashes, six transitions, fall in any one-second window. */
export function tooManyFlashes(times: readonly number[]): boolean {
	return mostInASecond(times) > MOST_TRANSITIONS;
}

const linear = (byte: number) => {
	const c = byte / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** R / (R + G + B) in the linear values of the relative luminance formula; 0 for black. */
function redShare([r, g, b]: RGB): number {
	const [R, G, B] = [linear(r), linear(g), linear(b)];
	const sum = R + G + B;
	return sum > 0 ? R / sum : 0;
}

/**
 * The red series turns at a reversal of this much red share. A smaller swing can never be
 * a red transition: no saturated red is more than 0.145 from a colour within 0.05 of its
 * red share (checked over the sRGB cube in steps of 5).
 */
const RED_TURN = 0.05;

/** R / (R + G + B) of 0.8 or more, in the linear values of the relative luminance formula. */
export function isSaturatedRed(rgb: RGB): boolean {
	return redShare(rgb) >= 0.8;
}

/** CIE 1976 u'v' of an sRGB colour, or undefined for black, which has none. */
function chromaticity([r, g, b]: RGB): [number, number] | undefined {
	const [R, G, B] = [linear(r), linear(g), linear(b)];
	const X = 0.4124564 * R + 0.3575761 * G + 0.1804375 * B;
	const Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
	const Z = 0.0193339 * R + 0.119192 * G + 0.9503041 * B;
	const d = X + 15 * Y + 3 * Z;
	if (d === 0) return undefined;
	return [(4 * X) / d, (9 * Y) / d];
}

/** Distance between two colours in the u'v' diagram; Infinity when either is black. */
export function chromaDistance(a: RGB, b: RGB): number {
	const p = chromaticity(a);
	const q = chromaticity(b);
	if (!p || !q) return Number.POSITIVE_INFINITY;
	return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

/** One side saturated red, the other not, and more than 0.2 apart in u'v'. */
export function isRedTransition(a: RGB, b: RGB): boolean {
	return isSaturatedRed(a) !== isSaturatedRed(b) && chromaDistance(a, b) > 0.2;
}

/**
 * When a point's colour goes to or from saturated red: a red transition (Note 3) between
 * adjacent peaks and valleys of its red share, timed where it ends.
 */
export function redTransitionTimes(
	samples: readonly { t: number; rgb: RGB }[],
): number[] {
	const extremes = peaksAndValleys(samples, (s) => redShare(s.rgb), RED_TURN);
	const times: number[] = [];
	for (let i = 1; i < extremes.length; i++) {
		const from = extremes[i - 1] as { rgb: RGB };
		const to = extremes[i] as { t: number; rgb: RGB };
		if (isRedTransition(from.rgb, to.rgb)) times.push(to.t);
	}
	return times;
}

/**
 * The pixels that flash more than three times in some second, from RGBA frames of one size
 * in time order: 1 where a pixel does, 0 where it does not.
 */
export function flashMasks(
	frames: readonly { t: number; data: Uint8ClampedArray | Uint8Array }[],
	pixels: number,
): { general: Uint8Array; red: Uint8Array } {
	const general = new Uint8Array(pixels);
	const red = new Uint8Array(pixels);
	for (let p = 0; p < pixels; p++) {
		const o = p * 4;
		const first = frames[0]?.data;
		if (!first) break;
		let changes = false;
		for (const { data } of frames) {
			if (
				data[o] !== first[o] ||
				data[o + 1] !== first[o + 1] ||
				data[o + 2] !== first[o + 2]
			) {
				changes = true;
				break;
			}
		}
		if (!changes) continue;
		const samples = frames.map(({ t, data }) => {
			const rgb = [
				data[o] as number,
				data[o + 1] as number,
				data[o + 2] as number,
			] as const;
			return { t, rgb, l: luminance([...rgb]) };
		});
		if (tooManyFlashes(transitionTimes(samples))) general[p] = 1;
		if (tooManyFlashes(redTransitionTimes(samples))) red[p] = 1;
	}
	return { general, red };
}

/** The most flagged pixels inside any one field-sized rectangle on a width-wide mask. */
export function worstFieldArea(
	mask: Uint8Array,
	width: number,
	height: number,
): number {
	const w = Math.min(FIELD.width, width);
	const h = Math.min(FIELD.height, height);
	// Summed-area table, one row and column of zeros in front.
	const sums = new Float64Array((width + 1) * (height + 1));
	for (let y = 0; y < height; y++) {
		let row = 0;
		for (let x = 0; x < width; x++) {
			row += mask[y * width + x] as number;
			sums[(y + 1) * (width + 1) + x + 1] =
				(sums[y * (width + 1) + x + 1] as number) + row;
		}
	}
	const at = (x: number, y: number) => sums[y * (width + 1) + x] as number;
	let worst = 0;
	for (let y = 0; y + h <= height; y++) {
		for (let x = 0; x + w <= width; x++) {
			const area = at(x + w, y + h) - at(x, y + h) - at(x + w, y) + at(x, y);
			if (area > worst) worst = area;
		}
	}
	return worst;
}
