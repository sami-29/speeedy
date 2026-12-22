import { WPM_MAX, WPM_MIN } from "../reader/wpm.ts";

export type NumericParseResult =
	| { ok: true; value: number }
	| { ok: false; reason: "invalid" | "range" };

const WHOLE = /^\d+$/;
const DECIMAL = /^\d+(?:\.\d+)?$/;

/** A WPM typed into the palette: a whole number in the reader's speed range. */
export function parseWpmInput(raw: string): NumericParseResult {
	const text = raw.trim();
	if (!WHOLE.test(text)) return { ok: false, reason: "invalid" };
	const value = Number(text);
	if (!Number.isFinite(value) || value < WPM_MIN || value > WPM_MAX) {
		return { ok: false, reason: "range" };
	}
	return { ok: true, value };
}

/** A percentage typed into the palette: a number from 0 to 100. */
export function parsePercentInput(raw: string): NumericParseResult {
	const text = raw.trim();
	if (!DECIMAL.test(text)) return { ok: false, reason: "invalid" };
	const value = Number(text);
	if (!Number.isFinite(value) || value < 0 || value > 100) {
		return { ok: false, reason: "range" };
	}
	return { ok: true, value };
}
