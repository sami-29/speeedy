import { describe, expect, it } from "vitest";
import {
	parsePercentInput,
	parseWpmInput,
} from "../src/lib/command/numeric.ts";

describe("inline numeric parsing", () => {
	it("accepts whole WPM values inside the reader's range", () => {
		expect(parseWpmInput("100")).toEqual({ ok: true, value: 100 });
		expect(parseWpmInput(" 340 ")).toEqual({ ok: true, value: 340 });
		expect(parseWpmInput("1600")).toEqual({ ok: true, value: 1600 });
	});

	it("rejects malformed and out-of-range WPM input", () => {
		expect(parseWpmInput("")).toEqual({ ok: false, reason: "invalid" });
		expect(parseWpmInput("3.5")).toEqual({ ok: false, reason: "invalid" });
		expect(parseWpmInput("fast")).toEqual({ ok: false, reason: "invalid" });
		expect(parseWpmInput("99")).toEqual({ ok: false, reason: "range" });
		expect(parseWpmInput("1601")).toEqual({ ok: false, reason: "range" });
	});

	it("accepts percentages from 0 to 100, whole or decimal", () => {
		expect(parsePercentInput("0")).toEqual({ ok: true, value: 0 });
		expect(parsePercentInput("42")).toEqual({ ok: true, value: 42 });
		expect(parsePercentInput(" 42.5 ")).toEqual({ ok: true, value: 42.5 });
		expect(parsePercentInput("100")).toEqual({ ok: true, value: 100 });
	});

	it("rejects malformed and out-of-range percentages", () => {
		expect(parsePercentInput("")).toEqual({ ok: false, reason: "invalid" });
		expect(parsePercentInput("-1")).toEqual({ ok: false, reason: "invalid" });
		expect(parsePercentInput("half")).toEqual({ ok: false, reason: "invalid" });
		expect(parsePercentInput("101")).toEqual({ ok: false, reason: "range" });
		expect(parsePercentInput("100.1")).toEqual({ ok: false, reason: "range" });
	});
});
