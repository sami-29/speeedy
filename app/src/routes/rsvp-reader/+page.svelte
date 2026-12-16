<script lang="ts">
import FaqSection from "#lib/FaqSection.svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import SearchPage from "#lib/SearchPage.svelte";
import SearchSection from "#lib/SearchSection.svelte";

const faq = [
	{ question: m.rsvp_faq_free_q(), answer: m.rsvp_faq_free_a() },
	{ question: m.rsvp_faq_red_q(), answer: m.rsvp_faq_red_a() },
	{ question: m.rsvp_faq_speed_q(), answer: m.rsvp_faq_speed_a() },
	{ question: m.rsvp_faq_study_q(), answer: m.rsvp_faq_study_a() },
	{ question: m.rsvp_faq_offline_q(), answer: m.rsvp_faq_offline_a() },
];
</script>

<SearchPage
	path="/rsvp-reader"
	title={m.rsvp_title()}
	description={m.rsvp_description()}
	headline={m.rsvp_headline()}
	lead={m.rsvp_lead()}
>
	<SearchSection title={m.rsvp_what_title()}>
		<p>{m.rsvp_what_text()}</p>
		<p>{m.rsvp_what_orp()}</p>
	</SearchSection>
	<SearchSection title={m.rsvp_set_title()}>
		<ul class="list-disc space-y-s-1 pl-s-3">
			<li>{m.rsvp_set_speed()}</li>
			<li>{m.rsvp_set_chunk()}</li>
			<li>{m.rsvp_set_smart()}</li>
			<li>{m.rsvp_set_punctuation()}</li>
			<li>{m.rsvp_set_ramp()}</li>
			<li>{m.rsvp_set_paused()}</li>
		</ul>
	</SearchSection>
	<SearchSection title={m.rsvp_back_title()}>
		<p>{m.rsvp_back_text()}</p>
	</SearchSection>
	<SearchSection title={m.rsvp_modes_title()}>
		<p>{m.rsvp_modes_text()}</p>
	</SearchSection>
	<SearchSection title={m.rsvp_expect_title()}>
		<p>{m.rsvp_expect_text()}</p>
		<p class="label">
			<a class="underline" href={localizeHref("/learn/what-is-rsvp")}>{m.rsvp_expect_link()}</a>
		</p>
	</SearchSection>
	<SearchSection title={m.rsvp_private_title()}>
		<p>{m.rsvp_private_text()}</p>
		<p class="label">
			<a class="underline" href="https://github.com/sami-29/speeedy">{m.home_source_link()}</a>
		</p>
	</SearchSection>
	<SearchSection title={m.rsvp_files_title()}>
		<ul class="label space-y-s-1">
			<li><a class="underline" href={localizeHref("/pdf-speed-reader")}>{m.rsvp_files_pdf()}</a></li>
			<li><a class="underline" href={localizeHref("/epub-speed-reader")}>{m.rsvp_files_epub()}</a></li>
			<li><a class="underline" href={localizeHref("/docx-speed-reader")}>{m.rsvp_files_docx()}</a></li>
		</ul>
	</SearchSection>
	<FaqSection items={faq} />
</SearchPage>
