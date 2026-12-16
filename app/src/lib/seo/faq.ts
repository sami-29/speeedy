// The FAQPage structured data for a search page's questions. The same question and answer
// strings render on the page, so what a search engine reads is exactly what a reader sees.

export type FaqItem = { question: string; answer: string };

export function buildFaqPage(items: readonly FaqItem[]) {
	if (items.length === 0) throw new Error("An FAQ needs at least one question");
	for (const { question, answer } of items) {
		if (question.trim() === "" || answer.trim() === "")
			throw new Error("An FAQ question and its answer must both have text");
	}
	return {
		"@context": "https://schema.org",
		"@type": "FAQPage",
		mainEntity: items.map(({ question, answer }) => ({
			"@type": "Question",
			name: question,
			acceptedAnswer: { "@type": "Answer", text: answer },
		})),
	};
}
