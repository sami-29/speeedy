import fc from "fast-check";
import { describe, expect, it } from "vitest";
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

describe("blanks: gate properties", () => {
	/** Edits over letters: change, add or drop one. A swap of two letters is two edits. */
	function distance(a: string[], b: string[]) {
		const row = Array.from({ length: b.length + 1 }, (_, j) => j);
		for (let i = 1; i <= a.length; i++) {
			let diagonal = row[0] ?? 0;
			row[0] = i;
			for (let j = 1; j <= b.length; j++) {
				const above = row[j] ?? 0;
				row[j] = Math.min(
					above + 1,
					(row[j - 1] ?? 0) + 1,
					diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
				);
				diagonal = above;
			}
		}
		return row[b.length] ?? 0;
	}
	const fold = (letter: string) =>
		letter
			.toLowerCase()
			.normalize("NFD")
			.replace(/[\u0300-\u036f]/g, "");

	it("accepts a typo only from five letters on, and only one edit, never a swap", () => {
		// Ticket 112: one wrong letter in words of five letters or more; a different real
		// word two edits away ("plain", "plane") is refused. Hand oracle: edit distance.
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom("a", "b", "c", "A", "é", "e"), {
					minLength: 1,
					maxLength: 8,
				}),
				fc.array(fc.constantFrom("a", "b", "c", "B", "e", "é", "É"), {
					maxLength: 9,
				}),
				(word, guess) => {
					const wanted = word.map(fold);
					const typed = guess.map(fold);
					const allowed = wanted.length >= 5 ? 1 : 0;
					return (
						acceptsAnswer(word.join(""), guess.join(""), "en") ===
						(typed.length > 0 && distance(wanted, typed) <= allowed)
					);
				},
			),
			{ seed: 41, numRuns: 6000 },
		);
	});

	it("never throws, whatever the strings and the language tag", () => {
		const tags = [
			"en",
			"tr",
			"und",
			"",
			"bad tag",
			"x-private",
			"en_US",
			"zh-Hant-TW",
		];
		fc.assert(
			fc.property(
				fc.string({ unit: "binary", maxLength: 24 }),
				fc.string({ unit: "binary", maxLength: 24 }),
				fc.constantFrom(...tags),
				(word, answer, language) => {
					acceptsAnswer(word, answer, language);
					const blocks = [
						{ kind: "paragraph" as const, text: `${word}. ${answer}.` },
					];
					pickBlanks(blocks, new Map(), language, answer);
					return true;
				},
			),
			{ seed: 42, numRuns: 400 },
		);
	});

	it("picks well-formed blanks: five at most, in order, each pointing at its word, each accepted", () => {
		// No apostrophe or separator forms here: a prompt that shows part of an answer inside
		// a longer word is a separate finding.
		const vocab = [
			"Marta",
			"the",
			"Quito",
			"café",
			"cafe\u0301",
			"3.14",
			"14",
			"1,200",
			"moon",
			"moons",
			"re-enter",
			"enter",
			"Connor",
			"harbour",
			"and",
			"Straße",
			"STRASSE",
			"İzmir",
			"izmir",
			"naïve",
			"naive",
			"kitten",
			"ribbons",
			"12th",
			"Mr.",
			"e.g.",
			"🐋",
			"北京",
			"今天",
			"سَفَرٌ",
			"שלום",
			"ฉัน",
		];
		const sentence = fc
			.tuple(
				fc.array(fc.constantFrom(...vocab), { minLength: 1, maxLength: 7 }),
				fc.constantFrom(".", "!", "?", ". ", "…"),
			)
			.map(([words, end]) => words.join(" ") + end);
		const paragraph = fc
			.array(sentence, { minLength: 1, maxLength: 6 })
			.map((sentences) => sentences.join(" "));
		// Whole words as a reader sees them, letters and digits, folded by hand.
		const wordsOf = (text: string): string[] =>
			text
				.toLowerCase()
				.normalize("NFD")
				.replace(/[\u0300-\u036f]/g, "")
				.replaceAll("ß", "ss")
				.match(/\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{M}]+/gu) ?? [];
		fc.assert(
			fc.property(
				fc.array(paragraph, { minLength: 1, maxLength: 2 }),
				fc.constantFrom("en", "de", "und", "fr"),
				fc.constantFrom("", "Show the text Fill in blanks"),
				(texts, language, visible) => {
					const blocks = texts.map((text) => ({
						kind: "paragraph" as const,
						text,
					}));
					const counts = countWords(blocks, language);
					let step = counts.next();
					while (!step.done) step = counts.next();
					const blanks = pickBlanks(blocks, step.value, language, visible);
					if (blanks.length > 5) return false;
					return blanks.every((blank, i) => {
						const text = blocks[blank.block]?.text ?? "";
						const from = blank.start - blank.before.length;
						const answer = wordsOf(blank.word).join(" ");
						const previous = blanks[i - 1];
						return (
							text.slice(blank.start, blank.start + blank.word.length) ===
								blank.word &&
							text.indexOf(blank.before + blank.word + blank.after, from) ===
								from &&
							acceptsAnswer(blank.word, blank.word, language) &&
							(!previous ||
								previous.block < blank.block ||
								(previous.block === blank.block &&
									previous.start < blank.start)) &&
							!wordsOf(visible).includes(answer) &&
							blanks.every(
								(other) =>
									!` ${wordsOf(`${other.before} ${other.after}`).join(" ")} `.includes(
										` ${answer} `,
									),
							)
						);
					});
				},
			),
			{ seed: 43, numRuns: 3000 },
		);
	});
});

describe("gate findings: blanks that are wrong", () => {
	// Whole words a reader sees: letters and digits, so an apostrophe or hyphen splits.
	const wordsOf = (text: string): string[] =>
		text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

	it.each([
		// "Marta's" shows Marta; "12" is blank 1, so blank 2 asks for a word on view.
		"On 12 May Marta's boat left. Then Marta waved.",
		// "O\u2019Connor" shows Connor in the same prompt that asks for it.
		"O\u2019Connor met Connor.",
		"The Oslo's lamps were lit on 5 May. Then Oslo slept.",
	])("no prompt shows an answer inside a longer word: %s", (text) => {
		// Ticket 112 and the rule "no answer is visible in an earlier or the same prompt".
		const blanks = pick(text);
		for (const blank of blanks)
			for (const other of blanks)
				expect(
					wordsOf(`${other.before} ${other.after}`),
					`${blank.word} on view in ${other.before}___${other.after}`,
				).not.toContain(blank.word.toLowerCase());
	});

	it("a soft hyphen, which no reader sees, does not make the printed word wrong", () => {
		// U+00AD is invisible except at a line break (Unicode Standard, section 23.2).
		expect(acceptsAnswer("ex\u00adample", "example", "en")).toBe(true);
		expect(acceptsAnswer("co\u00adoperate", "cooperate", "en")).toBe(true);
	});

	it.each([
		["zero-width space", "\u200b"],
		["left-to-right mark", "\u200e"],
		["right-to-left mark", "\u200f"],
		["word joiner", "\u2060"],
	])("a %s around a correct answer is ignored", (_name, mark) => {
		// Type it ignores them (they are not words); pasted answers often carry them.
		expect(acceptsAnswer("plain", `plain${mark}`, "en")).toBe(true);
		expect(acceptsAnswer("plain", `${mark}plain`, "en")).toBe(true);
		expect(acceptsAnswer("שלום", `${mark}שלום`, "he")).toBe(true);
		expect(acceptsAnswer("42", `${mark}42`, "he")).toBe(true);
	});

	it("the Ukrainian apostrophe is accepted as typed on the keyboard", () => {
		// U+02BC is the apostrophe of Ukrainian books; keyboards type U+0027 or U+2019.
		expect(acceptsAnswer("м\u02bcяч", "м'яч", "uk")).toBe(true);
		expect(acceptsAnswer("п\u02bcять", "п'ять", "uk")).toBe(true);
		expect(acceptsAnswer("м\u02bcяч", "м\u2019яч", "uk")).toBe(true);
	});
});
