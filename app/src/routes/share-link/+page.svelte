<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import Seo from "#lib/Seo.svelte";
import ShareLinkCreator from "#lib/share/ShareLinkCreator.svelte";

// The page for writers. The creator is the same one /s shows; the questions under it are the
// ones a writer asks before pasting their work into someone else's site.
const questions = [
	{ id: "see", q: m.share_q_see(), a: m.share_a_see() },
	{ id: "long", q: m.share_q_long(), a: m.share_a_long() },
	{ id: "expire", q: m.share_q_expire(), a: m.share_a_expire() },
	{ id: "reader", q: m.share_q_reader(), a: m.share_a_reader() },
];
</script>

<Seo
	title={m.share_page_title()}
	description={m.share_page_description()}
	path="/share-link"
/>

<section class="page-column pt-s-5 pb-s-5">
	<h1 class="headline enter">{m.share_title()}</h1>
	<p class="lead max-w-[34ch]">{m.share_page_lead()}</p>
	<div class="max-w-[40rem]">
		<ShareLinkCreator />
	</div>
</section>

<section class="page-column pb-s-4">
	<ul class="questions rule-heavy">
		{#each questions as item (item.id)}
			<li id={item.id}>
				<h2 class="title">{item.q}</h2>
				<p class="max-w-[60ch]">{item.a}</p>
			</li>
		{/each}
	</ul>
</section>

<style>
	.questions li {
		display: grid;
		gap: var(--spacing-s-1);
		padding-block: var(--spacing-s-3);
	}
	.questions li + li {
		border-top: 2px solid var(--color-ink);
	}
</style>
