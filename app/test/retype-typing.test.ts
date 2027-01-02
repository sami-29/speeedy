import type { Block, Document } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import {
	canonicalize,
	createTypingSession,
	extractTarget,
	targetFromText,
	textMatches,
} from "../src/lib/retype/index.ts";

function setup(
	text: string,
	options: Partial<Parameters<typeof createTypingSession>[0]> = {},
) {
	const target = targetFromText(text);
	let clock = 0;
	const session = createTypingSession({
		target,
		now: () => clock,
		...options,
	});
	const advance = (ms: number) => {
		clock += ms;
	};
	const type = (textToType: string, step = 100) => {
		for (const char of textToType) {
			advance(step);
			session.setInput(session.snapshot().input + char);
		}
	};
	return { session, target, advance, type };
}

const documentOf = (...blocks: Block[]): Document => ({
	version: 1,
	blocks,
});

describe("retype character matching", () => {
	it("matches straight quotes with curly ones in both directions", () => {
		expect(textMatches("don’t", "don't")).toBe(true);
		expect(textMatches("don't", "don’t")).toBe(true);
		expect(textMatches("“Hi”", '"Hi"')).toBe(true);
		expect(textMatches('"Hi"', "“Hi”")).toBe(true);
		expect(textMatches("‘a’", "'a'")).toBe(true);
		expect(canonicalize("“Hi” ‘x’")).toBe("\"Hi\" 'x'");
	});

	it("matches a hyphen with any dash in both directions", () => {
		for (const dash of ["-", "–", "—", "−", "‐", "‑"])
			expect(textMatches("a—b", `a${dash}b`), dash).toBe(true);
		expect(textMatches("a-b", "a—b")).toBe(true);
		expect(textMatches("a–b", "a—b")).toBe(true);
	});

	it("matches three dots with an ellipsis in both directions", () => {
		expect(textMatches("wait…", "wait...")).toBe(true);
		expect(textMatches("wait...", "wait…")).toBe(true);
		expect(textMatches("wait..", "wait…")).toBe(false);
		expect(canonicalize("wait…")).toBe("wait...");
	});

	it("matches any whitespace character with any other", () => {
		expect(textMatches("a b", "a\tb")).toBe(true);
		expect(textMatches("a\u00a0b", "a b")).toBe(true);
		expect(textMatches("a\nb", "a b")).toBe(true);
		expect(textMatches("a  b", "a b")).toBe(false);
	});

	it("matches everything else exactly, accents and case included", () => {
		expect(textMatches("café", "cafe")).toBe(false);
		expect(textMatches("café", "café")).toBe(true);
		expect(textMatches("Hello", "hello")).toBe(false);
		expect(textMatches("a-b", "a_b")).toBe(false);
	});

	it("judges curly quotes, dashes, ellipses and spaces correctly while typing", () => {
		const curly = setup("“Hello” — wait…");
		curly.type('"Hello" - wait...');
		expect(curly.session.snapshot().marks.every((mark) => mark.correct)).toBe(
			true,
		);
		expect(curly.session.snapshot().atEnd).toBe(true);

		const plain = setup('"Hi" - ok...');
		plain.type("“Hi” — ok…");
		expect(plain.session.snapshot().marks.every((mark) => mark.correct)).toBe(
			true,
		);
		expect(plain.session.snapshot().atEnd).toBe(true);
	});

	it("treats a block break as a space to type", () => {
		const target = extractTarget(
			documentOf(
				{ kind: "paragraph", text: "one", spans: [] },
				{ kind: "paragraph", text: "two", spans: [] },
			),
		);
		expect(target.text).toBe("one\ntwo");
		const session = createTypingSession({ target, now: () => 0 });
		session.setInput("one two");
		expect(session.snapshot().marks.every((mark) => mark.correct)).toBe(true);
		expect(session.snapshot().atEnd).toBe(true);
	});

	it("marks mistakes without blocking and shows what should be there", () => {
		const { session, type } = setup("cat");
		type("cot");
		const snapshot = session.snapshot();
		expect(snapshot.marks.map((mark) => mark.correct)).toEqual([
			true,
			false,
			true,
		]);
		expect(snapshot.marks[1]).toMatchObject({ text: "o", expected: "a" });
		expect(snapshot.cursor).toBe(3);
		expect(snapshot.atEnd).toBe(true);
		expect(snapshot.correctChars).toBe(2);
		expect(snapshot.typedChars).toBe(3);
		expect(snapshot.place).toEqual({ offset: 3, finishedWords: 1 });
	});

	it("keeps accents exact while typing", () => {
		const { session, type } = setup("café");
		type("cafe");
		expect(session.snapshot().marks.at(-1)).toMatchObject({
			correct: false,
			expected: "é",
		});
		session.backspace();
		session.setInput(`${session.snapshot().input}é`);
		expect(session.snapshot().marks.every((mark) => mark.correct)).toBe(true);
		expect(session.snapshot().cursor).toBe(4);
	});

	it("marks extra characters as wrong without throwing", () => {
		const { session, type } = setup("cat");
		type("cats");
		const snapshot = session.snapshot();
		expect(snapshot.atEnd).toBe(true);
		expect(snapshot.marks).toHaveLength(4);
		expect(snapshot.marks[3]).toMatchObject({ correct: false, expected: "" });
		expect(snapshot.typedChars).toBe(4);
		expect(snapshot.correctChars).toBe(3);
	});

	it("does not let a wrong character block past an ellipsis", () => {
		const { session, type } = setup("a…b");
		type("axb");
		const snapshot = session.snapshot();
		expect(snapshot.marks.map((mark) => mark.correct)).toEqual([
			true,
			false,
			true,
		]);
		expect(snapshot.marks[1]).toMatchObject({ text: "x", expected: "…" });
		expect(snapshot.cursor).toBe(snapshot.end);
		expect(snapshot.atEnd).toBe(true);
	});

	it("does not let one wrong ellipsis swallow several target characters", () => {
		const { session, type } = setup("abc");
		type("…bc");
		const snapshot = session.snapshot();
		expect(snapshot.marks.map((mark) => mark.correct)).toEqual([
			false,
			true,
			true,
		]);
		expect(snapshot.marks[0]).toMatchObject({ text: "…", expected: "a" });
		expect(snapshot.atEnd).toBe(true);
	});

	it("finishes an ellipsis after a wrong character in its middle", () => {
		const { session, type } = setup("a…b");
		type("a.xb");
		const snapshot = session.snapshot();
		expect(snapshot.marks.map((mark) => mark.correct)).toEqual([
			true,
			true,
			false,
			true,
		]);
		expect(snapshot.atEnd).toBe(true);
	});

	it("counts a wrong astral character as one typed character", () => {
		const { session, type } = setup("a");
		type("a");
		session.setInput("a😀");
		const snapshot = session.snapshot();
		expect(snapshot.typedChars).toBe(2);
		expect(snapshot.correctChars).toBe(1);
		expect(snapshot.marks.at(-1)?.text).toBe("😀");
		expect(snapshot.marks.at(-1)?.correct).toBe(false);
	});
});

describe("retype typing session edits", () => {
	it("types the whole target and keeps the place at the end", () => {
		const { session, type, target } = setup("Hello, world!");
		const before = session.snapshot();
		expect(before.input).toBe("");
		expect(before.atEnd).toBe(false);
		type("Hello, world!");
		const snapshot = session.snapshot();
		expect(snapshot.input).toBe("Hello, world!");
		expect(snapshot.marks.every((mark) => mark.correct)).toBe(true);
		expect(snapshot.correctChars).toBe(13);
		expect(snapshot.typedChars).toBe(13);
		expect(snapshot.cursor).toBe(13);
		expect(snapshot.atEnd).toBe(true);
		expect(snapshot.finishedWords).toBe(2);
		expect(snapshot.place).toEqual({
			offset: target.text.length,
			finishedWords: 2,
		});
		expect(snapshot.result).toBeNull();
	});

	it("backspaces one character at a time and restores the marks", () => {
		const { session, type, advance } = setup("abc");
		type("abx");
		session.backspace();
		expect(session.snapshot().input).toBe("ab");
		expect(session.snapshot().marks.every((mark) => mark.correct)).toBe(true);
		expect(session.snapshot().correctChars).toBe(2);
		expect(session.snapshot().typedChars).toBe(2);
		advance(100);
		session.setInput("abc");
		expect(session.snapshot().atEnd).toBe(true);
		expect(session.snapshot().marks.every((mark) => mark.correct)).toBe(true);
	});

	it("backspaces on an empty field without changing the time", () => {
		const { session, advance } = setup("abc");
		const before = session.snapshot();
		advance(2_000);
		session.backspace();
		const after = session.snapshot();
		expect(after.input).toBe("");
		expect(after.typedChars).toBe(0);
		expect(after.activeMs).toBe(before.activeMs);
	});

	it("backspaces into and out of an ellipsis typed as three dots", () => {
		const { session, type } = setup("wait…");
		type("wait.");
		expect(session.snapshot().cursor).toBe(4);
		expect(session.snapshot().marks.every((mark) => mark.correct)).toBe(true);
		expect(session.snapshot().finishedWords).toBe(0);
		expect(session.snapshot().place).toEqual({ offset: 0, finishedWords: 0 });
		type("..");
		expect(session.snapshot().cursor).toBe(5);
		expect(session.snapshot().atEnd).toBe(true);
		expect(session.snapshot().finishedWords).toBe(1);
		session.backspace();
		expect(session.snapshot().input).toBe("wait..");
		expect(session.snapshot().cursor).toBe(4);
		expect(session.snapshot().finishedWords).toBe(0);
		session.backspace();
		session.backspace();
		session.backspace();
		expect(session.snapshot().input).toBe("wai");
		expect(session.snapshot().cursor).toBe(3);
		expect(session.snapshot().marks.every((mark) => mark.correct)).toBe(true);
	});

	it("backspaces an ellipsis character typed for three dots in one step", () => {
		const { session, type } = setup("wait...");
		type("wait…");
		expect(session.snapshot().cursor).toBe(7);
		expect(session.snapshot().atEnd).toBe(true);
		expect(session.snapshot().marks.every((mark) => mark.correct)).toBe(true);
		session.backspace();
		expect(session.snapshot().input).toBe("wait");
		expect(session.snapshot().cursor).toBe(4);
		expect(session.snapshot().finishedWords).toBe(0);
		expect(session.snapshot().marks.every((mark) => mark.correct)).toBe(true);
	});

	it("refuses pasted text and leaves the field as it was", () => {
		const { session } = setup("hello");
		const before = session.snapshot();
		const after = session.paste("hello");
		expect(after).toEqual(before);
		expect(session.snapshot().input).toBe("");
		expect(session.snapshot().typedChars).toBe(0);
	});

	it("judges nothing in the middle of an IME composition", () => {
		const { session, type } = setup("café");
		type("caf");
		const before = session.snapshot();
		session.beginComposition();
		expect(session.snapshot().composing).toBe(true);
		session.compose("café");
		expect(session.snapshot().composition).toBe("café");
		expect(session.snapshot().input).toBe("caf");
		expect(session.snapshot().marks).toEqual(before.marks);
		expect(session.snapshot().correctChars).toBe(3);
		expect(session.snapshot().typedChars).toBe(3);
		// An input event fired during composition updates only the preview.
		session.setInput("cafe\u0301");
		expect(session.snapshot().input).toBe("caf");
		expect(session.snapshot().marks).toEqual(before.marks);
		session.endComposition("café");
		const after = session.snapshot();
		expect(after.composing).toBe(false);
		expect(after.composition).toBe("");
		expect(after.input).toBe("café");
		expect(after.marks.every((mark) => mark.correct)).toBe(true);
		expect(after.atEnd).toBe(true);
	});

	it("cancels a composition without judging it", () => {
		const { session, type } = setup("café");
		type("caf");
		const before = session.snapshot();
		session.beginComposition();
		session.compose("cafex");
		session.cancelComposition();
		const after = session.snapshot();
		expect(after.composing).toBe(false);
		expect(after.composition).toBe("");
		expect(after.input).toBe("caf");
		expect(after.marks).toEqual(before.marks);
	});

	it("keeps the place at the last finished word and resumes from it", () => {
		const first = setup("Hello, world! Again");
		first.type("Hello, wor");
		expect(first.session.snapshot().place).toEqual({
			offset: 7,
			finishedWords: 1,
		});
		const second = setup("Hello, world! Again", { startOffset: 7 });
		expect(second.session.snapshot().start).toBe(7);
		second.type("world! Again");
		const snapshot = second.session.snapshot();
		expect(snapshot.marks.every((mark) => mark.correct)).toBe(true);
		expect(snapshot.cursor).toBe(19);
		expect(snapshot.atEnd).toBe(true);
		expect(snapshot.finishedWords).toBe(3);
		expect(snapshot.place).toEqual({ offset: 19, finishedWords: 3 });
		expect(snapshot.typedChars).toBe(12);
		expect(snapshot.correctChars).toBe(12);
	});

	it("stops at the end offset it is given, even if the reader types more", () => {
		const { session, type } = setup("one two three", { endOffset: 7 });
		type("one two");
		expect(session.snapshot().atEnd).toBe(true);
		expect(session.snapshot().cursor).toBe(7);
		expect(session.snapshot().place).toEqual({ offset: 7, finishedWords: 2 });
		type("x");
		const extra = session.snapshot();
		expect(extra.atEnd).toBe(true);
		expect(extra.cursor).toBe(7);
		expect(extra.marks.at(-1)).toMatchObject({
			text: "x",
			correct: false,
			expected: "",
		});
	});

	it("is already at the end when its window is empty", () => {
		const { session } = setup("abc", { startOffset: 0, endOffset: 0 });
		const snapshot = session.snapshot();
		expect(snapshot.atEnd).toBe(true);
		expect(snapshot.cursor).toBe(0);
		expect(snapshot.place).toEqual({ offset: 0, finishedWords: 0 });
	});
});

describe("retype session speed", () => {
	const twenty = Array.from({ length: 20 }, () => "word").join(" ");

	it("reports speed and accuracy once twenty words are finished", () => {
		const { session, type } = setup(twenty);
		type(twenty, 50);
		const snapshot = session.snapshot();
		expect(snapshot.finishedWords).toBe(20);
		expect(snapshot.result).not.toBeNull();
		expect(snapshot.result?.correctChars).toBe(twenty.length);
		expect(snapshot.result?.typedChars).toBe(twenty.length);
		expect(snapshot.result?.words).toBe(20);
		expect(snapshot.result?.activeMs).toBe((twenty.length - 1) * 50);
		expect(snapshot.result?.accuracy).toBe(100);
		expect(snapshot.result?.wpm).toBeCloseTo(
			twenty.length / 5 / (((twenty.length - 1) * 50) / 60_000),
		);
	});

	it("does not count a long pause between keys", () => {
		const { session, advance, type } = setup(twenty);
		const firstTen = twenty.slice(0, 10);
		type(firstTen, 100);
		advance(6_000);
		type(twenty.slice(10), 100);
		const snapshot = session.snapshot();
		expect(snapshot.result?.activeMs).toBe(9_700);
		expect(snapshot.result?.words).toBe(20);
	});

	it("saves no result for less than twenty finished words", () => {
		const prefix = twenty.split(" ").slice(0, 19).join(" ");
		const { session, type } = setup(twenty);
		type(`${prefix} w`);
		expect(session.snapshot().finishedWords).toBe(19);
		expect(session.snapshot().result).toBeNull();
	});

	it("lets backspace correct a mistake before stopping", () => {
		const { session, type } = setup(twenty);
		const wrong = `${twenty.slice(0, -1)}x`;
		type(wrong, 100);
		expect(session.snapshot().result?.accuracy).toBeLessThan(100);
		session.backspace();
		session.setInput(twenty);
		const snapshot = session.snapshot();
		expect(snapshot.result?.accuracy).toBe(100);
		expect(snapshot.result?.correctChars).toBe(twenty.length);
		expect(snapshot.result?.typedChars).toBe(twenty.length);
	});
});
