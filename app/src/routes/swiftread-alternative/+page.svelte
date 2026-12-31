<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import SearchPage from "#lib/SearchPage.svelte";
import SearchSection from "#lib/SearchSection.svelte";
</script>

<SearchPage
	path="/swiftread-alternative"
	title={m.swiftread_title()}
	description={m.swiftread_description()}
	headline={m.swiftread_headline()}
	lead={m.swiftread_lead()}
>
	<SearchSection title={m.swiftread_vendor_title()}>
		<p class="label">{m.swiftread_vendor_date()}</p>
		<ul class="list-disc space-y-s-1 pl-s-3">
			<li>{m.swiftread_vendor_free()}</li>
			<li>{m.swiftread_vendor_pdf()}</li>
			<li>{m.swiftread_vendor_listen()}</li>
		</ul>
		<p>{m.swiftread_vendor_price()}</p>
		<ul class="label space-y-s-1">
			<li>
				<a class="underline" href="https://swiftread.com/pricing" rel="noopener">{m.swiftread_vendor_pricing_link()}</a>
			</li>
			<li>
				<a class="underline" href="https://swiftread.com/" rel="noopener">{m.swiftread_vendor_home_link()}</a>
			</li>
		</ul>
	</SearchSection>
	<SearchSection title={m.swiftread_speeedy_title()}>
		<ul class="list-disc space-y-s-1 pl-s-3">
			<li>{m.swiftread_speeedy_limit()}</li>
			<li>{m.swiftread_speeedy_listen()}</li>
			<li>{m.swiftread_speeedy_formats()}</li>
			<li>{m.swiftread_speeedy_local()}</li>
			<li>
				{m.swiftread_speeedy_open()}
				<a class="underline" href="https://github.com/sami-29/speeedy">{m.home_source_link()}</a>
			</li>
		</ul>
		<p>
			{m.swiftread_speeedy_pledge()}
			<a class="underline" href={localizeHref("/terms")}>{m.swiftread_speeedy_terms_link()}</a>
		</p>
		<p>
			{m.swiftread_speeedy_plus()}
			<a class="underline" href={localizeHref("/plus")}>{m.swiftread_speeedy_plus_link()}</a>
		</p>
	</SearchSection>
	<SearchSection title={m.swiftread_when_title()}>
		<ul class="list-disc space-y-s-1 pl-s-3">
			<li>{m.swiftread_when_books()}</li>
			<li>{m.swiftread_when_web()}</li>
			<li>{m.swiftread_when_apps()}</li>
			<li>{m.swiftread_when_summaries()}</li>
		</ul>
		<p class="caption text-ink-2">{m.swiftread_unaffiliated()}</p>
	</SearchSection>
</SearchPage>
