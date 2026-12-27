import { expect, it } from "vitest";
import { acceptsAnswer } from "../src/lib/reader/blank-answer.ts";
import { countWords, pickBlanks } from "../src/lib/reader/blanks.ts";
import type { Passage } from "../src/lib/reader/passage.ts";

it("compares whole words with the same accents, case and apostrophes as Type it", () => {
	expect(acceptsAnswer("Café", " CAFE ", "en")).toBe(true);
	expect(acceptsAnswer("İzmir", "izmir", "tr")).toBe(true);
	expect(acceptsAnswer("سَفَرٌ", "سفر", "ar")).toBe(true);
	expect(acceptsAnswer("don’t", "DON'T", "en")).toBe(true);
	for (const [word, other] of [
		["パリ", "ハリ"],
		["ม้า", "มา"],
		["बढ़ा", "बढा"],
		["cat", "cats"],
		["cat", " "],
	] as const)
		expect(acceptsAnswer(word, other, "und")).toBe(false);
});

it("allows a single letter change, addition or omission from five visible letters on", () => {
	for (const guess of [
		"plait",
		"plain",
		"plains",
		"plaiin",
		"plai",
		"lain",
		"xplain",
		"pláin",
	]) {
		expect(acceptsAnswer("plain", guess, "en"), guess).toBe(true);
	}
	for (const guess of [
		"plian",
		"plane",
		"pla!n",
		"plain2",
		"pla in",
		"plai🐋",
		"plai!!",
	])
		expect(acceptsAnswer("plain", guess, "en"), guess).toBe(false);
	expect(acceptsAnswer("trail", "train", "en")).toBe(true);
	expect(acceptsAnswer("read", "reed", "en")).toBe(false);
	expect(acceptsAnswer("don’t", "dont", "en")).toBe(false);
	expect(acceptsAnswer("aßbc", "assbd", "de")).toBe(false);
	expect(acceptsAnswer("𐐀𐐁𐐂𐐃", "𐐀𐐁𐐂𐐄", "und")).toBe(false);
	expect(acceptsAnswer("𐐀𐐁𐐂𐐃𐐄", "𐐀𐐁𐐂𐐃", "und")).toBe(true);
	expect(acceptsAnswer("किताब", "किसाब", "hi")).toBe(false);
	expect(acceptsAnswer("ひらがなの", "ひらかなの", "ja")).toBe(true);
});

it("keeps numeric spelling exact, including grouping, decimals and digits in names", () => {
	for (const value of ["1,200.50", "١٬٢٣٤", "1.200,5", "00001", "12345"])
		expect(acceptsAnswer(value, ` ${value} `, "und")).toBe(true);
	for (const [word, guess] of [
		["1,200", "1200"],
		["1.50", "1.5"],
		["12345", "12346"],
		["١٢٣٤٥", "١٢٣٤"],
		["12345", "12345a"],
		["flight42", "flighx42"],
		["１２３４５", "12345"],
	] as const)
		expect(acceptsAnswer(word, guess, "und")).toBe(false);
});

function pick(text: string, language = "en", rest = "", visible = "") {
	const blocks = [{ kind: "paragraph", text }] as const;
	const counts = countWords([...blocks, { text: rest }], language);
	let step = counts.next();
	while (!step.done) step = counts.next();
	return pickBlanks(blocks, step.value, language, visible);
}

it("prefers the rare word across the whole book, even in an unfinished sentence", () => {
	expect(
		pick("The kitten chased ribbons", "en", "KITTEN chásed ".repeat(1000)),
	).toEqual([
		{
			before: "The kitten chased ",
			word: "ribbons",
			after: "",
			block: 0,
			start: 18,
		},
	]);
	expect(
		pick("The kitten chased ribbons", "en", "ribbons chased"),
	).toMatchObject([{ word: "kitten" }]);
});

it("takes one word per sentence, spaced through a passage, with names and numbers first", () => {
	const text = Array.from(
		{ length: 20 },
		(_, i) => `The distance is ${600 + i} miles.`,
	).join(" ");
	const blanks = pick(text);
	expect(blanks.map((b) => Number(b.word))).toEqual([600, 604, 608, 612, 616]);
	expect(pick(text)).toEqual(blanks);
	for (const blank of blanks)
		expect(text.slice(blank.start, blank.start + 3)).toBe(blank.word);
	expect(
		pick(
			"A visitor from Quito waved. The river is 3.14 miles wide.",
			"en",
			"Quito 3.14 ".repeat(10),
		),
	).toMatchObject([{ word: "Quito" }, { word: "3.14" }]);
	expect(pick("Dr. García paid 1,200.50 euros to Mrs. Lane.")).toMatchObject([
		{
			word: "1,200.50",
			before: "Dr. García paid ",
			after: " euros to Mrs. Lane.",
		},
	]);
	expect(pick("12 17 22")).toHaveLength(1);
});

it("never reveals a blank in its sentence, another prompt, or the surrounding controls", () => {
	expect(pick("The CAFÉ is the cafe\u0301.")).toEqual([]);
	expect(
		pick("I met Marta. MARTÁ waved. A Café opened. The CAFE closed.").map(
			(b) => b.word,
		),
	).toEqual(["Marta", "Café"]);
	expect(
		pick(
			"The text is in the blanks.",
			"en",
			"",
			"Show the text Fill in blanks",
		),
	).toEqual([]);
	expect(
		pick(
			"The café is open. A visitor sat at the café.",
			"en",
			"café ".repeat(50),
		),
	).toMatchObject([{ word: "open" }, { word: "visitor" }]);
	// The second sentence would rather lose the name, but the first one shows it.
	const [first, second] = pick("Oslo sold 17 lamps. Traders praised Oslo.");
	expect(first).toMatchObject({ word: "17" });
	expect(second?.word).toMatch(/^(Traders|praised)$/);
	expect(pick("The and it or you. But this is in the.")).toEqual([]);
	expect(pick("fog ".repeat(1500))).toEqual([]);
	expect(pick("Echo. Echo. Echo.")).toEqual([]);
	expect(pick("🌙 🦋 🐋!")).toEqual([]);
	expect(pick("the 3.14 and 3.14")).toEqual([]);
});
it("uses real word boundaries and keeps surrounding punctuation, scripts and direction intact", () => {
	for (const [text, language] of [
		["今日は公園で猫を見た。", "ja"],
		["北京今天下雨。", "zh"],
		["هذا نَهْر جميل.", "ar"],
		["ต้นไม้ในสวน", "th"],
		["🕊️ We met O’Connor in the café.", "en"],
		["We re-enter the café 🦋.", "en"],
		["👩🏾‍💻 We saw 北京 and سَفَرٌ.", "und"],
		["𐐀𐐁 and the 𐐂𐐃", "bad tag"],
	] as const) {
		const blanks = pick(text, language);
		expect(blanks, text).toHaveLength(1);
		for (const { before, word, after } of blanks) {
			expect(before + word + after).toBe(text);
			expect(word).toMatch(/^[\p{L}\p{M}’']+$/u);
		}
	}
	expect(pick("We met O’Connor.")).toMatchObject([{ word: "O’Connor" }]);
	expect(pick("We re-enter.")).toMatchObject([
		{ word: "enter", before: "We re-" },
	]);
	expect(pick("نهر النهر نَهْر.", "ar")).toMatchObject([{ word: "النهر" }]);
	expect(pick(`${"the ".repeat(1499)}moon`)).toMatchObject([{ word: "moon" }]);
});
it("skips tables, headings and code, and treats list items with context as separate sentences", () => {
	const blocks: Passage["blocks"] = [
		{ kind: "table-text", text: "Fruit | 12 | 23" },
		{ kind: "heading", text: "Chapter 12" },
		{ kind: "code", text: "var n = 2" },
		{ kind: "list-item", text: "Bring 3 tents" },
		{ kind: "list-item", text: "Pack 7 torches" },
	];
	expect(pickBlanks(blocks, new Map(), "en", "")).toMatchObject([
		{ block: 3, word: "3" },
		{ block: 4, word: "7" },
	]);
});

it("doesn't offer a blank for function words or a familiar adverb", () => {
	expect(
		pick("This is my own. Can you do it? It has been here and there."),
	).toEqual([]);
	expect(pick("Soon afterwards the yeast dies.")).toMatchObject([
		{ word: "yeast" },
	]);
	expect(pick("Dr. Smith came from the U.S. Embassy in 2024.")).toMatchObject([
		{ word: "2024", before: "Dr. Smith came from the U.S. Embassy in " },
	]);
});
