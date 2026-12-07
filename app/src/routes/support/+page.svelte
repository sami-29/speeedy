<script lang="ts">
import { onMount } from "svelte";
import FeedbackButton from "#lib/feedback/FeedbackButton.svelte";
import NewsletterForm from "#lib/NewsletterForm.svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import SearchSection from "#lib/SearchSection.svelte";
import Seo from "#lib/Seo.svelte";
import { KOFI_URL, REPO_URL, SUPPORTERS, supportLinks } from "#lib/support.ts";
import { visitContext } from "#lib/visit.ts";

// The prerendered page is the web's. In the Android app, which may carry no payment UI, the
// tip and the line to Plus are taken out once the page knows where it runs.
let links = $state(supportLinks("web"));
onMount(() => {
	links = supportLinks(visitContext().surface);
});
</script>

<Seo title={m.support_title()} description={m.support_description()} path="/support" />

<section class="page-column pt-s-5 pb-s-5">
	<h1 class="headline enter">{m.support_headline()}</h1>
	<p class="lead max-w-[34ch]">{m.support_lead()}</p>
</section>

{#if links.tip}
	<SearchSection title={m.support_tip_title()}>
		<p>{m.support_tip_text()}</p>
		<p>
			<a class="button-primary" href={KOFI_URL} rel="noopener">{m.support_tip_link()}</a>
		</p>
	</SearchSection>
{/if}

<SearchSection title={m.support_free_title()}>
	<ul class="ways">
		<li>
			<a class="underline" href={REPO_URL} rel="noopener">{m.support_free_star()}</a>
			{m.support_free_star_text()}
		</li>
		<li>
			<a class="underline" href={localizeHref("/share-link")}>{m.support_free_share()}</a>
			{m.support_free_share_text()}
		</li>
		<li class="feedback">
			<span>{m.support_free_feedback()}</span>
			<FeedbackButton />
		</li>
	</ul>
</SearchSection>

{#if links.plus}
	<SearchSection title={m.support_plus_title()}>
		<p>{m.support_plus_text()}</p>
		<p><a class="underline" href={localizeHref("/plus")}>{m.support_plus_link()}</a></p>
	</SearchSection>
{/if}

<section class="page-column pb-s-4">
	<div class="rule-heavy pt-s-4">
		<NewsletterForm page="support" variant="full" />
	</div>
</section>

<section class="page-column pb-s-4" id="thanks">
	<h2 class="title rule-heavy pt-s-4">{m.support_thanks_title()}</h2>
	<p class="max-w-[60ch]">
		{m.support_thanks_text()}
		{SUPPORTERS.join(", ")}.
	</p>
</section>

<style>
	.ways li {
		padding-block: var(--spacing-s-2);
		border-top: 1px solid var(--color-rule);
	}
	.ways li:first-child {
		border-top: 0;
		padding-top: 0;
	}
	.ways li:last-child {
		padding-bottom: 0;
	}
	/* The button keeps its 44px touch box, whose label sits centred in it; the margin takes
	   the empty part under the label out of the section's spacing. */
	.feedback {
		margin-bottom: -0.625rem;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-2);
	}
</style>
