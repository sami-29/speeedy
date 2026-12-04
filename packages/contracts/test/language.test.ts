import { describe, expect, it } from "vitest";
import { isSessionLanguage, normalizeLanguageTag } from "../src/index.ts";

describe("normalizeLanguageTag", () => {
	it("gives the primary language of a valid tag, canonical and lowercase", () => {
		expect(normalizeLanguageTag("en-GB")).toBe("en");
		expect(normalizeLanguageTag("EN")).toBe("en");
		expect(normalizeLanguageTag(" fr-CA ")).toBe("fr");
		expect(normalizeLanguageTag("eng")).toBe("en");
		expect(normalizeLanguageTag("fre")).toBe("fr");
		expect(normalizeLanguageTag("iw")).toBe("he");
		expect(normalizeLanguageTag("pt-BR")).toBe("pt");
	});

	it("gives null for und, a malformed tag or anything that is not a tag", () => {
		for (const value of [
			"und",
			"und-Latn",
			"",
			"   ",
			"english",
			"en_GB",
			"x".repeat(36),
			null,
			undefined,
			12,
			{},
		]) {
			expect(normalizeLanguageTag(value)).toBeNull();
		}
	});
});

describe("isSessionLanguage", () => {
	it("accepts exactly the values the normaliser gives back unchanged", () => {
		const values: unknown[] = [
			"en",
			"fr",
			"de",
			"he",
			"haw",
			"und",
			"EN",
			"en-GB",
			"eng",
			"fre",
			"iw",
			" en",
			"",
			"english",
			"zzzz",
			null,
			12,
		];
		for (const value of values) {
			expect(isSessionLanguage(value)).toBe(
				typeof value === "string" && normalizeLanguageTag(value) === value,
			);
		}
	});
});
