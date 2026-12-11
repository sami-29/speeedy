<script lang="ts">
import { onMount } from "svelte";
import HowItWorks from "#lib/demo/HowItWorks.svelte";
import LiveDemo from "#lib/demo/LiveDemo.svelte";
import { startLegacyImport } from "#lib/legacy-import/start.ts";
import type { DocumentMeta } from "#lib/library/store.ts";
import PasteBox from "#lib/PasteBox.svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { startDemo, startReader } from "#lib/reader/start.ts";
import Seo from "#lib/Seo.svelte";
import { SITE_ORIGIN } from "#lib/seo/site.ts";
import { buildWebApplication, renderJsonLd } from "#lib/seo/web-app.ts";
import { goto } from "$app/navigation";

// The front door never sends anyone on by itself. A reader who has a text in the Library
// gets one link back to it.
let latest = $state.raw<DocumentMeta | null>(null);

// The Library's code loads after the page: it is not part of what a first visitor waits on.
const openLibrary = () =>
	Promise.all([
		import("#lib/library/instance.ts"),
		import("#lib/library/recent.ts"),
	]);

async function findLatest() {
	try {
		await startLegacyImport();
		const [{ library }, { latestDocument }] = await openLibrary();
		latest = await latestDocument(library());
	} catch {
		// No Library to read, as with blocked storage: no link.
	}
}

/** /reader opens the Library's current document, so the link names it first. */
async function resume(event: MouseEvent, id: string) {
	// A click that opens a new tab or window is left to the browser.
	const here = !(
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey ||
		event.altKey
	);
	if (here) event.preventDefault();
	const [{ library }] = await openLibrary();
	await library()
		.setCurrent(id)
		.catch(() => undefined);
	if (here) await goto(localizeHref("/reader"));
}

onMount(() => {
	void findLatest();
});
</script>

<Seo title={m.home_title()} description={m.home_description()} path="/" />

<!-- What the home page is, for a search engine: the reader app itself, free to use. The same
     words as the page's description, so the two never drift apart. -->
<svelte:head>
	{@html renderJsonLd(
		buildWebApplication(SITE_ORIGIN, {
			name: m.site_name(),
			description: m.home_description(),
		}),
	)}
</svelte:head>

<section class="page-column pt-s-5 pb-s-6">
	<h1 class="headline enter">{m.home_headline()}</h1>
	<div>
		<p class="lead max-w-[30ch]">{m.home_lead()}</p>
		<div class="hero mt-s-4">
			<div class="live">
				<LiveDemo />
			</div>
			<div class="start">
				<PasteBox
					onstart={(source) => startReader(source)}
					ondemo={startDemo}
				/>
				{#if latest}
					{@const id = latest.id}
					<p class="mt-s-2 break-words">
						<a href={localizeHref("/reader")} onclick={(event) => resume(event, id)}
							>{m.home_continue()} <em>{latest.title}</em></a
						>
					</p>
				{/if}
			</div>
		</div>
		<p class="mt-s-5">
			<span class="numeral block">{m.hero_speed_value()}</span>
			<span class="caption mt-s-2 block text-ink-2">{m.hero_speed_label()}</span>
		</p>
		<p class="label mt-s-4">
			<a href={localizeHref("/spreeder-alternative")}>{m.home_alternative()}</a>
		</p>
		<p class="label mt-s-1">
			<a href={localizeHref("/learn")}>{m.home_learn()}</a>
		</p>
	</div>
</section>
<HowItWorks />
<section class="page-column">
	<h2 class="title rule-heavy pt-s-4">{m.home_facts_title()}</h2>
	<ul class="max-w-[36ch] space-y-s-1">
		<li>{m.home_fact_account()}</li>
		<li>{m.home_fact_local()}</li>
		<li>
			{m.home_fact_open()}
			<a href="https://github.com/sami-29/speeedy">{m.home_source_link()}</a>
		</li>
	</ul>
</section>

<style>
	/* The live word beside the paste box; on a narrow screen, above it. */
	.hero {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--spacing-s-3);
	}

	@media (min-width: 861px) {
		.hero {
			grid-template-columns: minmax(0, 1fr) minmax(0, 20rem);
			align-items: start;
		}

		.live {
			grid-column: 2;
			grid-row: 1;
		}

		.start {
			grid-column: 1;
			grid-row: 1;
		}
	}
</style>
