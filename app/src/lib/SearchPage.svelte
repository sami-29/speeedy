<script lang="ts">
import type { Snippet } from "svelte";
import LiveDemo from "#lib/demo/LiveDemo.svelte";
import { say } from "#lib/learn/say.ts";
import PasteBox from "#lib/PasteBox.svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import type { ReaderPreset } from "#lib/reader/settings.ts";
import { startReader } from "#lib/reader/start.ts";
import SearchSection from "#lib/SearchSection.svelte";
import Seo from "#lib/Seo.svelte";
import { relatedLinks } from "#lib/seo/links.ts";

// The frame every search page shares: the head tags, a headline, a lead, the live word demo,
// the paste and drop box that opens /reader, and then the sections only that page has. The
// sections go in as children, each one a `SearchSection`, and a list of related pages ends it.
let {
	path,
	title,
	description,
	headline,
	lead,
	note,
	preset,
	children,
}: {
	path: string;
	title: string;
	description: string;
	headline: string;
	lead: string;
	/** A line under the box, for what Start will do on this page. */
	note?: string;
	/** A reader preset Start asks for. */
	preset?: ReaderPreset;
	children: Snippet;
} = $props();

const related = $derived(relatedLinks(path));
</script>

<Seo {title} {description} {path} />

<section class="page-column pt-s-5 pb-s-5">
	<h1 class="headline enter">{headline}</h1>
	<div>
		<p class="lead max-w-[34ch]">{lead}</p>
		<div class="mt-s-4 grid max-w-[40rem] gap-s-3">
			<LiveDemo />
			<PasteBox onstart={(source) => startReader(source, preset)} />
			{#if note}
				<p class="caption text-ink-2">{note}</p>
			{/if}
		</div>
	</div>
</section>

{@render children()}

{#if related.length > 0}
	<SearchSection title={m.learn_related_title()}>
		<ul class="space-y-s-1">
			{#each related as link (link.path)}
				<li><a class="underline" href={localizeHref(link.path)}>{say(link.labelKey)}</a></li>
			{/each}
		</ul>
	</SearchSection>
{/if}
