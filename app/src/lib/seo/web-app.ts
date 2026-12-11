// The structured data a search engine reads off the home page: what Speeedy is, that it runs in
// a browser, and that it costs nothing to read with. Nothing guessed is in here: no rating, no
// review count, no price but zero, because a made-up one is worse than none.

export type WebApplicationInput = { name: string; description: string };

export function buildWebApplication(
	origin: string,
	{ name, description }: WebApplicationInput,
) {
	return {
		"@context": "https://schema.org",
		"@type": "WebApplication",
		name,
		url: `${origin}/`,
		description,
		applicationCategory: "EducationalApplication",
		operatingSystem: "Any",
		browserRequirements: "Requires JavaScript",
		isAccessibleForFree: true,
		offers: {
			"@type": "Offer",
			price: "0",
			priceCurrency: "USD",
		},
	};
}

/**
 * The `<script type="application/ld+json">` element for the home page. `<` is escaped because a
 * JSON-LD block is HTML: a `</script>` inside any string would end the element early.
 */
export function renderJsonLd(data: unknown): string {
	const json = JSON.stringify(data).replace(/</g, "\\u003c");
	return `<script type="application/ld+json">${json}</script>`;
}
