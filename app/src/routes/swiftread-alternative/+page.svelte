<script lang="ts">
import { onMount } from "svelte";
import { showQuiz } from "#lib/ai/features.svelte.ts";
import { plusFigures } from "#lib/legal/figures.ts";
import { PLUS_ON_SALE } from "#lib/legal/status.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import SearchPage from "#lib/SearchPage.svelte";
import SearchSection from "#lib/SearchSection.svelte";
import { plusOffer } from "#lib/support.ts";
import { visitContext } from "#lib/visit.ts";

// The Plus price comes from the plan data. The Android app may show no price, so the paid
// row goes away there, as it does on /plus.
const figures = plusFigures();
let offer = $state(plusOffer("web", PLUS_ON_SALE));
onMount(() => {
	offer = plusOffer(visitContext().surface, PLUS_ON_SALE);
});

const rows = $derived([
	{
		what: m.swiftread_table_pdf(),
		speeedy: m.swiftread_table_none(),
		swiftread: m.swiftread_vendor_pdf(),
	},
	{
		what: m.swiftread_table_listen(),
		speeedy: m.swiftread_table_none(),
		swiftread: m.swiftread_vendor_listen(),
	},
	...(offer.price
		? [
				{
					what: m.swiftread_table_paid(),
					speeedy: m.swiftread_table_price({
						monthly: figures.monthly,
						annual: figures.annual,
					}),
					swiftread: m.swiftread_vendor_price(),
				},
			]
		: []),
]);
</script>

<SearchPage
	path="/swiftread-alternative"
	title={m.swiftread_title()}
	description={m.swiftread_description()}
	headline={m.swiftread_headline()}
	lead={m.swiftread_lead()}
>
	<SearchSection title={m.swiftread_table_title()}>
		<table class="w-full border-collapse text-left" aria-label={m.swiftread_table_label()}>
			<thead>
				<tr class="rule-heavy align-top">
					<th scope="col" class="label py-s-1 pr-s-2">{m.swiftread_table_what()}</th>
					<th scope="col" class="py-s-1 pr-s-2 font-bold">Speeedy</th>
					<th scope="col" class="label py-s-1">SwiftRead</th>
				</tr>
			</thead>
			<tbody>
				{#each rows as row (row.what)}
					<tr class="border-t-2 border-rule align-top">
						<th scope="row" class="py-s-1 pr-s-2 font-normal">{row.what}</th>
						<td class="py-s-1 pr-s-2 font-bold">{row.speeedy}</td>
						<td class="py-s-1 text-ink-2">{row.swiftread}</td>
					</tr>
				{/each}
			</tbody>
		</table>
		<p>{m.swiftread_speeedy_limits()}</p>
		<p class="caption text-ink-2">
			{m.swiftread_vendor_date()}
			<a class="underline" href="https://swiftread.com/pricing" rel="noopener">{m.swiftread_vendor_pricing_link()}</a>
		</p>
	</SearchSection>
	<SearchSection title={m.swiftread_free_title()}>
		<ul class="list-disc space-y-s-1 pl-s-3">
			<li>{m.swiftread_free_modes()}</li>
			<li>{m.swiftread_free_formats()}</li>
			<li>{m.swiftread_free_practice()}</li>
			{#if showQuiz()}
				<li>{m.swiftread_free_quiz({ freeQuizzes: figures.freeQuizzes })}</li>
			{/if}
			<li>{m.swiftread_free_local()}</li>
			<li>
				{m.swiftread_free_open()}
				<a class="underline" href="https://github.com/sami-29/speeedy">{m.home_source_link()}</a>
			</li>
		</ul>
		<p>
			{m.swiftread_free_pledge()}
			<a class="underline" href={localizeHref("/terms")}>{m.swiftread_free_terms_link()}</a>
		</p>
		<p>
			{showQuiz()
				? m.swiftread_free_plus_quiz({ quizzes: figures.quizzes })
				: m.swiftread_free_plus()}
			<a class="underline" href={localizeHref("/plus")}>{m.swiftread_free_plus_link()}</a>
		</p>
	</SearchSection>
	<SearchSection title={m.swiftread_next_title()}>
		<p>{m.swiftread_next_intro()}</p>
		<ul class="list-disc space-y-s-1 pl-s-3">
			<li>{m.swiftread_next_extension()}</li>
			<li>{m.swiftread_next_android()}</li>
			<li>{m.swiftread_next_summaries()}</li>
		</ul>
		<p class="caption text-ink-2">{m.swiftread_unaffiliated()}</p>
	</SearchSection>
</SearchPage>
