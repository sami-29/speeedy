import { describe, expect, it } from "vitest";
import { sharedWords } from "../src/lib/reader/shared-words.ts";

function marked(text: string, answer: string, language = "en") {
	const parts = sharedWords([{ text }], answer, language).flat();
	expect(parts.map((part) => part.text).join("")).toBe(text);
	return parts.filter((part) => part.shared).map((part) => part.text);
}

describe("shared words", () => {
	it("marks each occurrence as written, including decomposed accents", () => {
		expect(marked("CAFÉ, cafe\u0301! cafeteria", "Cafe")).toEqual([
			"CAFÉ",
			"cafe\u0301",
		]);
		expect(marked("İZMİR ırmak", "izmir IRMAK", "tr")).toEqual([
			"İZMİR",
			"ırmak",
		]);
	});

	it("ignores case even when uppercase letters change length or case depends on position", () => {
		expect(marked("Straße", "STRASSE", "de")).toEqual(["Straße"]);
		expect(marked("κόσμοσ", "ΚΟΣΜΟΣ", "el")).toEqual(["κόσμοσ"]);
	});

	it("never marks English function words the detector's list leaves out", () => {
		expect(
			marked(
				"So they all went up to meet them, and one of my boats can do it.",
				"so all up them one my can do boats",
			),
		).toEqual(["boats"]);
	});

	it("keeps short repeated content words when there is a word list", () => {
		expect(marked("cat ".repeat(6), "cat")).toEqual(Array(6).fill("cat"));
		expect(marked("le café et la lune", "le cafe et la lune", "fr-CA")).toEqual(
			["café", "lune"],
		);
	});

	it("compares whole numbers with separators, never substrings", () => {
		expect(marked("5 15 5.5 1,200.50 23", "5 1,200.50 123")).toEqual([
			"5",
			"1,200.50",
		]);
		expect(marked("١٬٢٣٤ ٥", "١٢٣٤ ٥", "ar")).toEqual(["٥"]);
	});

	it("keeps word boundaries, apostrophes, hyphens and emoji intact", () => {
		expect(marked("Don’t re-enter 🐋 — don't", "don't enter 🐋")).toEqual([
			"Don’t",
			"enter",
			"don't",
		]);
		expect(marked("north 北京 نَهْر", "北京 نهر", "und")).toEqual([
			"北京",
			"نَهْر",
		]);
	});

	it("finds words in both directions and without spaces", () => {
		expect(marked("سَفَرٌ بعيد", "سفر", "ar")).toEqual(["سَفَرٌ"]);
		expect(marked("今天北京下雨。", "北京", "zh")).toEqual(["北京"]);
		expect(marked("公園で猫を見た。", "猫", "ja")).toEqual(["猫"]);
	});

	it("keeps marks that make another word, and ignores the ones that only spell out vowels", () => {
		expect(marked("ビール", "ビル", "ja")).toEqual([]);
		expect(marked("パリ", "ハリ", "ja")).toEqual([]);
		expect(marked("ม้า", "มา", "th")).toEqual([]);
		expect(marked("कल", "कला", "hi")).toEqual([]);
		expect(marked("बढ़ा", "बढा", "hi")).toEqual([]);
		expect(marked("ビール", "ビール", "ja")).toEqual(["ビール"]);
		expect(marked("שָׁלוֹם", "שלום", "he")).toEqual(["שָׁלוֹם"]);
		expect(marked("Ёлка", "елка", "ru")).toEqual(["Ёлка"]);
	});

	it("skips common English words and frequent short words across blocks, but keeps numbers", () => {
		expect(marked("The moon and the stars", "THE and stars")).toEqual([
			"stars",
		]);
		const blocks = Array.from({ length: 6 }, () => ({ text: "και αστερια 7" }));
		const parts = sharedWords(blocks, "και αστερια 7", "el");
		for (const block of parts) {
			expect(
				block.filter((part) => part.shared).map((part) => part.text),
			).toEqual(["αστερια", "7"]);
		}
	});

	it("does not mark punctuation, loose marks or empty answers", () => {
		for (const answer of ["", "   ", "!!! ", "🪁", "\u0301"]) {
			expect(marked("!!! 🪁 \u0301 moon", answer)).toEqual([]);
		}
		expect(sharedWords([], "text", "und")).toEqual([]);
		expect(marked("moon", "moon", "bad tag")).toEqual(["moon"]);
	});

	it("can find the last word of a very long answer in a full passage", () => {
		const original = Array.from({ length: 1500 }, (_, i) => `item${i}`).join(
			" ",
		);
		expect(marked(original, `${"other ".repeat(100_000)}item1499`)).toEqual([
			"item1499",
		]);
	});
});
