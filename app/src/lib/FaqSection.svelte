<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { buildFaqPage, type FaqItem } from "#lib/seo/faq.ts";
import { renderJsonLd } from "#lib/seo/web-app.ts";

// A search page's questions: each one a heading with its answer under it, and the same text
// as FAQPage structured data in the head. Answers are plain text, so the two cannot differ.
let { items }: { items: FaqItem[] } = $props();
</script>

<svelte:head>
	{@html renderJsonLd(buildFaqPage(items))}
</svelte:head>

<section class="page-column pb-s-4">
	<h2 class="title rule-heavy pt-s-4">{m.faq_title()}</h2>
	<div class="max-w-[60ch] space-y-s-3">
		{#each items as item (item.question)}
			<div class="space-y-s-1">
				<h3 class="label">{item.question}</h3>
				<p>{item.answer}</p>
			</div>
		{/each}
	</div>
</section>
