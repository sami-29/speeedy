import type { Document } from "@speeedy/contracts";
import { createEngine, createSpeechClock } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import type { Highlight } from "../src/lib/reader/listen/listener.ts";
import { stageWord } from "../src/lib/reader/listen/stage-word.ts";

const paragraphs = (...texts: string[]): Document => ({
	version: 1,
	blocks: texts.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

function frames(doc: Document, language = "en", chunkSize = 1) {
	return createEngine({
		clock: createSpeechClock(),
		document: doc,
		language,
		settings: { wpm: 300, chunkSize },
	}).timeline.frames;
}

const word = (block: number, from: number, to: number): Highlight => ({
	kind: "word",
	block,
	from,
	to,
});

describe("The One-word view's word", () => {
	const doc = paragraphs("The cat sat down. It was 12 o'clock.");
	const all = frames(doc);

	it("is the word at the Cursor before the voice reports one", () => {
		expect(stageWord(doc, all, undefined, 0)?.text).toBe("The");
		expect(stageWord(doc, all, undefined, 2)?.text).toBe("sat");
	});

	it("stays on the word at the Cursor while a whole sentence is marked", () => {
		const sentence: Highlight = { kind: "sentence", block: 0, from: 0, to: 17 };
		expect(stageWord(doc, all, sentence, 0)?.text).toBe("The");
		expect(stageWord(doc, all, sentence, 1)?.text).toBe("cat");
	});

	it("is the text's own word the highlight marks, whatever the voice said", () => {
		// The voice says "twelve"; the highlight marks the text's "12".
		const at =
			doc.blocks[0] && "text" in doc.blocks[0] ? doc.blocks[0].text : "";
		const from = at.indexOf("12");
		expect(stageWord(doc, all, word(0, from, from + 2), 0)?.text).toBe("12");
	});

	it("follows the highlight back when the voice reports a word again", () => {
		expect(stageWord(doc, all, word(0, 4, 7), 3)?.text).toBe("cat");
	});

	it("keeps the punctuation next to the word, as RSVP does", () => {
		expect(stageWord(doc, all, word(0, 12, 17), 0)?.text).toBe("down.");
	});

	it("is always one word, even when the Timeline holds chunks", () => {
		const chunks = frames(doc, "en", 3);
		const shown = stageWord(doc, chunks, undefined, 0);
		expect(shown?.text).toBe("The");
		expect(shown?.words).toBe(1);
		expect(stageWord(doc, chunks, word(0, 4, 7), 0)?.words).toBe(1);
	});

	it("carries the quote the word is in, so its colour shows", () => {
		const quoted = paragraphs('She said "come here" and left.');
		const shown = stageWord(quoted, frames(quoted), word(0, 9, 14), 0);
		expect(shown?.text).toBe('"come');
		expect(shown?.context.inQuotes).toBe(true);
	});

	it("shows a Japanese phrase whole, where no space splits it", () => {
		const japanese = paragraphs("今日は晴れです。");
		const list = frames(japanese, "ja");
		const shown = stageWord(japanese, list, undefined, 0);
		expect(shown?.text).toBe(list[0]?.text);
		expect(shown?.text.length).toBeGreaterThan(0);
	});

	it("shows a right-to-left word as the text has it", () => {
		const hebrew = paragraphs("שלום עולם.");
		expect(
			stageWord(hebrew, frames(hebrew, "he"), word(0, 5, 10), 0)?.text,
		).toBe("עולם.");
	});

	it("is nothing for an empty text or a highlight outside it", () => {
		const empty = paragraphs("");
		expect(stageWord(empty, frames(empty), undefined, 0)).toBeNull();
		expect(stageWord(doc, all, word(4, 0, 3), 0)).toBeNull();
	});
});
