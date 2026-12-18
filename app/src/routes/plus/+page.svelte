<script lang="ts">
import { onMount } from "svelte";
import { plusFigures } from "#lib/legal/figures.ts";
import { PLUS_ON_SALE } from "#lib/legal/status.ts";
import NewsletterForm from "#lib/NewsletterForm.svelte";
import { m } from "#lib/paraglide/messages.js";
import Seo from "#lib/Seo.svelte";
import { plusOffer } from "#lib/support.ts";
import { visitContext } from "#lib/visit.ts";

// The figures come from the plan data, so the page cannot drift from what Plus sells. Until
// Plus goes on sale (ticket 71) there is no checkout: the page says so and offers the
// newsletter, which announces the day it opens.
const figures = plusFigures();

// The prerendered page is the web's. The Android app may carry no payment UI, so there the
// price, checkout and "opens soon" give way to a line saying where Plus is sold.
let offer = $state(plusOffer("web", PLUS_ON_SALE));
onMount(() => {
	offer = plusOffer(visitContext().surface, PLUS_ON_SALE);
});

const rows = [
	{
		id: "sync",
		figure: figures.sync,
		title: m.plus_sync_title(),
		text: m.plus_sync_text({ sync: figures.sync }),
	},
	{
		id: "voices",
		figure: m.plus_voices_figure({ hours: figures.hours }),
		title: m.plus_voices_title(),
		text: m.plus_voices_text({ hours: figures.hours }),
	},
	{
		id: "kokoro",
		figure: "Offline",
		title: "On-device Kokoro neural voice",
		text: "Unlimited local neural speech that runs directly in your browser with no hourly cap.",
	},
	{
		id: "priority",
		figure: "First",
		title: "Priority feedback & roadmap",
		text: "Bug reports and feature requests from Plus readers jump to the front of the queue and directly shape what ships next.",
	},
];

const upcoming = [
	{
		title: "Speed-Reading Course (Ch. 3–6)",
		text: "Structured drills and comprehension techniques built into Training.",
	},
	{
		title: "Custom Themes",
		text: "Build, tune, and save your own reading palettes beyond the three built-in themes.",
	},
	{
		title: "AI Recaps & Comprehension Quizzes",
		text: "Catch up on previous chapters and test retention on your own uploaded PDFs and EPUBs.",
	},
];

const free = [
	m.plus_free_modes(),
	m.plus_free_listen(),
	m.plus_free_library(),
	m.plus_free_stats(),
	m.plus_free_ads(),
];
</script>

<Seo title={m.plus_title()} description={m.plus_description()} path="/plus" />

<section class="page-column pt-s-5 pb-s-4">
	<h1 class="headline enter">{m.plus_headline()}</h1>
	<p class="lead max-w-[34ch]">{m.plus_lead()}</p>
</section>

<section class="page-column pb-s-4" aria-label={m.plus_rows_label()}>
	<ul class="rows rule-heavy">
		{#each rows as row (row.id)}
			<li class="row" id={row.id}>
				<p class="figure numeral">{row.figure}</p>
				<div class="space-y-s-1">
					<h2 class="title">{row.title}</h2>
					<p class="max-w-[52ch]">{row.text}</p>
				</div>
			</li>
		{/each}
		{#if offer.price}
			<li class="row paid" id="price">
				<div>
					<p class="figure numeral">
						<span class="strike">{figures.annual}</span>
						{figures.launch}<span class="unit label">first year · launch offer</span>
					</p>
					<p class="promo-pill mt-s-2">Save $20 · Until Jan 16, 2027</p>
				</div>
				<div class="space-y-s-1">
					<h2 class="title max-w-[22ch]">{m.plus_pays()}</h2>
					<p>
						Then {figures.annual}/yr, or {figures.monthly} a month. Discount applies automatically at
						checkout for your first year.
					</p>
				</div>
			</li>
		{/if}
	</ul>
	{#if !offer.price}
		<p class="rule-heavy pt-s-3 title">{m.plus_web_only()}</p>
	{:else if offer.checkout}
		<div class="paid rule-heavy space-y-s-2 pt-s-3">
			<a class="button-primary" href="/account/checkout">{m.plus_get()}</a>
			{#if offer.signIn}
				<p class="text-ink-2">
					{m.plus_have_it()}
					<a href="/account/sign-in?next=/account">{m.plus_sign_in()}</a>
				</p>
			{/if}
		</div>
	{:else}
		<div class="paid rule-heavy space-y-s-1 pt-s-3">
			<p class="title">{m.plus_soon()}</p>
			<p class="text-ink-2">{m.plus_soon_text()}</p>
		</div>
	{/if}
</section>

<section class="page-column pb-s-4" id="upcoming">
	<h2 class="title rule-heavy pt-s-4">Included in Plus as they ship.</h2>
	<ul class="free max-w-[52ch]">
		{#each upcoming as item (item.title)}
			<li><strong>{item.title}:</strong> {item.text}</li>
		{/each}
	</ul>
</section>

<section class="page-column pb-s-4" id="free">
	<h2 class="title rule-heavy pt-s-4">{m.plus_free_title()}</h2>
	<ul class="free max-w-[52ch]">
		{#each free as item (item)}
			<li>{item}</li>
		{/each}
	</ul>
</section>

<section class="page-column pb-s-4">
	<div class="rule-heavy pt-s-4">
		<NewsletterForm page="plus" variant="full" />
	</div>
</section>

<style>
	/* Hidden in the Android app from first paint (app.html marks it), before hydration swaps
	   in the line saying where Plus is sold. */
	:global(html[data-surface="twa"]) .paid {
		display: none;
	}
	.rows {
		display: grid;
	}
	.row {
		display: grid;
		gap: var(--spacing-s-2);
		padding-block: var(--spacing-s-4);
	}
	.row + .row {
		border-top: 2px solid var(--color-ink);
	}
	/* A row's figure is display type, scaled for a row rather than a whole screen. */
	.figure {
		font-size: clamp(3rem, 2.25rem + 3vw, 5rem);
		line-height: 0.9;
		white-space: nowrap;
	}
	.row h2 {
		line-height: 1.1;
		text-wrap: balance;
	}
	.strike {
		font-size: 0.52em;
		color: var(--color-ink-3);
		text-decoration: line-through;
		text-decoration-thickness: 3px;
		text-decoration-color: var(--color-red);
		margin-right: 0.2em;
	}
	.promo-pill {
		display: inline-block;
		background: var(--color-red);
		color: var(--color-on-red);
		padding: 6px 10px;
		font-size: 0.8125rem;
		font-weight: 800;
	}
	.unit {
		display: block;
		margin-top: var(--spacing-s-1);
		letter-spacing: 0;
		color: var(--color-ink-2);
	}
	.free li {
		padding-block: var(--spacing-s-2);
		border-top: 1px solid var(--color-rule);
	}
	@media (min-width: 640px) {
		.row {
			grid-template-columns: 16rem minmax(0, 1fr);
			gap: var(--spacing-s-3);
			align-items: start;
		}
	}
</style>
