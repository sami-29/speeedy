<script lang="ts">
import { onMount } from "svelte";
import { markChangelogSeen } from "#lib/changelog-badge.ts";
import NewsletterForm from "#lib/NewsletterForm.svelte";
import { m } from "#lib/paraglide/messages.js";
import Seo from "#lib/Seo.svelte";

let { data } = $props();

// Viewing this page clears the "new" mark on the version link.
onMount(() => {
	try {
		markChangelogSeen(localStorage);
	} catch {
		// Storage can be blocked; the mark simply stays for this visit.
	}
});
</script>

<Seo title={m.changelog_title()} description={m.changelog_description()} path="/changelog" />

<section class="page-column pt-s-5 pb-s-5">
	<h1 class="headline enter">{m.changelog_headline()}</h1>
	<p class="lead max-w-[34ch]">{m.changelog_lead()}</p>
</section>

{#each data.entries as entry (entry.version)}
	<section class="page-column pb-s-4" id="v{entry.version}" data-version={entry.version}>
		<h2 class="rule-heavy pt-s-4">
			<span class="title">{entry.version}</span>
			<span class="label text-ink-2">{entry.released ? entry.date : m.changelog_unreleased()}</span>
		</h2>
		{#each entry.groups as group (group.heading)}
			<div class="space-y-s-1">
				<h3 class="label">{group.heading}</h3>
				<ul class="items max-w-[60ch]">
					{#each group.items as item, index (index)}
						<li>
							{#each item as part, at (at)}
								{#if part.kind === "strong"}<strong>{part.text}</strong>{:else if part.kind === "code"}<code>{part.text}</code>{:else if part.kind === "link"}<a class="underline" href={part.href} rel="noopener">{part.text}</a>{:else}{part.text}{/if}
							{/each}
						</li>
					{/each}
				</ul>
			</div>
		{/each}
	</section>
	{#if entry.version === data.entries[0]?.version}
		<section class="page-column pb-s-4">
			<div class="rule-heavy pt-s-4">
				<NewsletterForm page="changelog" variant="full" />
			</div>
		</section>
	{/if}
{/each}

<style>
	h2 {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--spacing-s-2);
	}
	.items li {
		padding-block: var(--spacing-s-1);
		border-top: 1px solid var(--color-rule);
	}
	.items li:first-child {
		border-top: 0;
	}
	.items strong {
		font-weight: 650;
	}
	code {
		overflow-wrap: anywhere;
	}
</style>
