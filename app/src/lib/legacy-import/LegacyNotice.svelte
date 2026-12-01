<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { legacyNotice } from "./notice.svelte.ts";
</script>

<!-- The one-time notice for a reader who came from 1.x. It stays on every page until dismissed. -->
{#if legacyNotice.visible}
	<div class="rule-heavy mx-gutter mt-s-2"></div>
	<section class="poster pt-s-3 pb-s-3" aria-labelledby="legacy-notice-title">
		<h2 id="legacy-notice-title" class="title poster-head">{m.legacy_notice_title()}</h2>
		<div class="space-y-s-2">
			<p class="max-w-[60ch]">
				{legacyNotice.brought > 0 ? m.legacy_notice_brought() : m.legacy_notice_settings_only()}
			</p>
			<p class="max-w-[60ch]">{m.legacy_notice_pledge()}</p>
			<p class="max-w-[60ch]">{m.legacy_notice_documents()}</p>
			<p class="max-w-[60ch]">
				{m.privacy_analytics_lead()}
				<a class="underline" href={localizeHref("/privacy/events")}>{m.privacy_analytics_events_link()}</a>
			</p>
			<p class="max-w-[60ch]">
				{m.legacy_notice_classic()}
				<!-- Classic is its own build, not a route of this app: a full page load, never the client router. -->
				<a class="underline" href="/classic/" data-sveltekit-reload>{m.legacy_notice_classic_link()}</a>
			</p>
			<button
				type="button"
				class="segment border-2 border-ink"
				onclick={() => legacyNotice.dismiss()}
			>
				{m.legacy_notice_dismiss()}
			</button>
		</div>
	</section>
{/if}
