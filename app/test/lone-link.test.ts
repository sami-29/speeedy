import { describe, expect, it } from "vitest";
import { isLoneWebAddress } from "../src/lib/reader/lone-link.ts";

describe("isLoneWebAddress", () => {
	it("is true for one http or https address", () => {
		expect(isLoneWebAddress("https://example.com/some-article")).toBe(true);
		expect(isLoneWebAddress("http://example.com")).toBe(true);
		expect(isLoneWebAddress("HTTPS://Example.com/Path?q=1#top")).toBe(true);
	});

	it("ignores spaces and newlines around the address", () => {
		expect(isLoneWebAddress("  https://example.com/a  ")).toBe(true);
		expect(isLoneWebAddress("https://example.com/a\n")).toBe(true);
		expect(isLoneWebAddress("\r\n\thttps://example.com/a\r\n")).toBe(true);
	});

	it("sees through one pair of brackets or quotes, as email wraps an address", () => {
		expect(isLoneWebAddress("<https://example.com/a>")).toBe(true);
		expect(isLoneWebAddress('"https://example.com/a"')).toBe(true);
		expect(isLoneWebAddress("“https://example.com/a”")).toBe(true);
		expect(isLoneWebAddress("<https://example.com/a> and more")).toBe(false);
		expect(isLoneWebAddress('"example.com/a"')).toBe(false);
	});

	it("is false without a scheme, so it opens as before", () => {
		expect(isLoneWebAddress("example.com/article")).toBe(false);
		expect(isLoneWebAddress("www.example.com")).toBe(false);
		expect(isLoneWebAddress("//example.com/article")).toBe(false);
	});

	it("is false for an address in a sentence", () => {
		expect(isLoneWebAddress("Read https://example.com/a today")).toBe(false);
		expect(isLoneWebAddress("https://example.com/a is a good read")).toBe(
			false,
		);
		expect(isLoneWebAddress("See https://example.com/a")).toBe(false);
	});

	it("is false for two addresses", () => {
		expect(
			isLoneWebAddress("https://example.com/a\nhttps://example.com/b"),
		).toBe(false);
		expect(
			isLoneWebAddress("https://example.com/a https://example.com/b"),
		).toBe(false);
	});

	it("is false for other schemes and empty or broken addresses", () => {
		expect(isLoneWebAddress("ftp://example.com/file")).toBe(false);
		expect(isLoneWebAddress("mailto:me@example.com")).toBe(false);
		expect(isLoneWebAddress("javascript:alert(1)")).toBe(false);
		expect(isLoneWebAddress("https://")).toBe(false);
		expect(isLoneWebAddress("https:")).toBe(false);
		expect(isLoneWebAddress("")).toBe(false);
		expect(isLoneWebAddress("   \n")).toBe(false);
	});

	it("is false for ordinary text", () => {
		expect(isLoneWebAddress("The quick brown fox")).toBe(false);
		expect(isLoneWebAddress("https")).toBe(false);
	});
});
