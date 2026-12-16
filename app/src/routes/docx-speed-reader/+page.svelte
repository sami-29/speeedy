<script lang="ts">
import FaqSection from "#lib/FaqSection.svelte";
import { m } from "#lib/paraglide/messages.js";
import SearchPage from "#lib/SearchPage.svelte";
import SearchSection from "#lib/SearchSection.svelte";

const faq = [
	{ question: m.docx_faq_upload_q(), answer: m.docx_faq_upload_a() },
	{ question: m.docx_faq_gdocs_q(), answer: m.docx_faq_gdocs_a() },
	{ question: m.docx_faq_pages_q(), answer: m.docx_faq_pages_a() },
	{ question: m.docx_faq_place_q(), answer: m.docx_faq_place_a() },
	{ question: m.docx_faq_free_q(), answer: m.docx_faq_free_a() },
];
</script>

<SearchPage
	path="/docx-speed-reader"
	title={m.docx_title()}
	description={m.docx_description()}
	headline={m.docx_headline()}
	lead={m.docx_lead()}
>
	<SearchSection title={m.docx_opens_title()}>
		<p>{m.docx_opens_text()}</p>
		<ul class="list-disc space-y-s-1 pl-s-3">
			<li>{m.docx_opens_body()}</li>
			<li>{m.docx_opens_tables()}</li>
			<li>{m.docx_opens_left_out()}</li>
			<li>{m.docx_opens_changes()}</li>
			<li>{m.docx_opens_images()}</li>
		</ul>
	</SearchSection>
	<SearchSection title={m.docx_locked_title()}>
		<p>{m.docx_locked_text()}</p>
	</SearchSection>
	<SearchSection title={m.docx_old_title()}>
		<p>{m.docx_old_text()}</p>
	</SearchSection>
	<SearchSection title={m.docx_limits_title()}>
		<p>{m.docx_limits_text()}</p>
	</SearchSection>
	<SearchSection title={m.docx_use_title()}>
		<p>{m.docx_use_text()}</p>
	</SearchSection>
	<SearchSection title={m.docx_private_title()}>
		<p>{m.docx_private_text()}</p>
	</SearchSection>
	<FaqSection items={faq} />
</SearchPage>
