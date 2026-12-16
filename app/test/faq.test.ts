import { describe, expect, it } from "vitest";
import { buildFaqPage } from "../src/lib/seo/faq.ts";
import { renderJsonLd } from "../src/lib/seo/web-app.ts";

describe("buildFaqPage", () => {
	const items = [
		{ question: "Is it free?", answer: "Yes." },
		{ question: "Is my file uploaded?", answer: "No." },
	];
	const data = buildFaqPage(items);

	it("is an FAQPage with one Question per item, in order, word for word", () => {
		expect(data["@context"]).toBe("https://schema.org");
		expect(data["@type"]).toBe("FAQPage");
		expect(data.mainEntity).toEqual([
			{
				"@type": "Question",
				name: "Is it free?",
				acceptedAnswer: { "@type": "Answer", text: "Yes." },
			},
			{
				"@type": "Question",
				name: "Is my file uploaded?",
				acceptedAnswer: { "@type": "Answer", text: "No." },
			},
		]);
	});

	it("refuses an empty list or a blank question or answer", () => {
		expect(() => buildFaqPage([])).toThrow();
		expect(() => buildFaqPage([{ question: " ", answer: "Yes." }])).toThrow();
		expect(() => buildFaqPage([{ question: "Why?", answer: "" }])).toThrow();
	});

	it("renders as a JSON-LD block that parses back to the same data", () => {
		const html = renderJsonLd(data);
		const json =
			/^<script type="application\/ld\+json">([\s\S]*)<\/script>$/.exec(
				html,
			)?.[1];
		expect(JSON.parse(json ?? "")).toEqual(data);
	});
});
