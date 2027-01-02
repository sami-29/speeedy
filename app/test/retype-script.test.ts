import type { Block, Document } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import {
	detectDocumentScript,
	detectScript,
	isSupportedScript,
	supportsRetype,
} from "../src/lib/retype/index.ts";

const paragraph = (text: string): Block => ({
	kind: "paragraph",
	text,
	spans: [],
});

const documentOf = (...blocks: Block[]): Document => ({
	version: 1,
	blocks,
});

describe("retype script detection", () => {
	it("recognises Latin text with accents, digits and punctuation", () => {
		expect(detectScript("The café’s naïve résumé, page 12 — done.")).toBe(
			"latin",
		);
		expect(detectScript("ÀÉÎÕÜ ß ñ ç")).toBe("latin");
		expect(supportsRetype("Hello, world!")).toBe(true);
	});

	it("recognises Greek and Cyrillic text", () => {
		expect(detectScript("Καλημέρα κόσμε, πώς είσαι;")).toBe("greek");
		expect(detectScript("Привет, мир! Как дела?")).toBe("cyrillic");
		expect(supportsRetype("Καλημέρα")).toBe(true);
		expect(supportsRetype("Привет")).toBe(true);
	});

	it("allows a mixture of the three supported scripts", () => {
		expect(detectScript("Hello Καλημέρα Привет")).toBe("mixed");
		expect(isSupportedScript("mixed")).toBe(true);
	});

	it("rejects any unsupported script, even in a mostly Latin text", () => {
		for (const text of [
			"مرحبا بالعالم",
			"שלום עולם",
			"你好世界",
			"こんにちは世界",
			"안녕하세요",
			"नमस्ते दुनिया",
			"Hello 世界",
			"Привет 世界",
		])
			expect(detectScript(text), text).toBe("unsupported");
		expect(isSupportedScript("unsupported")).toBe(false);
		expect(supportsRetype("Hello 世界")).toBe(false);
	});

	it("ignores punctuation, numbers, emoji and combining marks", () => {
		expect(detectScript("— “Hello” … 123 !? 😀")).toBe("latin");
		expect(detectScript("😀 🎉 ★ → ∞")).toBe("none");
		expect(detectScript("12345 … — !?")).toBe("none");
		expect(detectScript("e\u0301")).toBe("latin");
		expect(detectScript("\u0301")).toBe("none");
		expect(isSupportedScript("none")).toBe(false);
		expect(supportsRetype("")).toBe(false);
	});

	it("reads the document's text blocks, not its image alt text", () => {
		const latin = documentOf(paragraph("Bonjour le monde"), {
			kind: "image-placeholder",
			alt: "世界",
		});
		expect(detectDocumentScript(latin)).toBe("latin");
		expect(detectDocumentScript(documentOf())).toBe("none");
	});
});
