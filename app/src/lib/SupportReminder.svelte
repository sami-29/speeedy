<script lang="ts">
import { onMount } from "svelte";
import { deviceStorage } from "#lib/device-storage.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { KOFI_URL, supportLinks } from "#lib/support.ts";
import { startSync } from "#lib/sync/instance.ts";
import { visitContext } from "#lib/visit.ts";

const DISMISS_KEY = "speeedy.support-dismissed";

let visible = $state(false);

onMount(async () => {
	const links = supportLinks(visitContext().surface);
	if (!links.tip && !links.plus) return;
	const storage = deviceStorage();
	if (storage?.getItem(DISMISS_KEY) === "1") return;
	const gate = await startSync().catch(() => null);
	if (gate && gate !== "off") return;
	visible = true;
});

function dismiss() {
	deviceStorage()?.setItem(DISMISS_KEY, "1");
	visible = false;
}
</script>

{#if visible}
	<aside class="support-reminder" aria-label={m.nav_support()}>
		<p class="text-sm text-ink-2">{m.support_reminder_text()}</p>
		<div class="actions">
			<a class="button-primary" href={KOFI_URL} rel="noopener">{m.support_reminder_kofi()}</a>
			<a class="segment" href={localizeHref("/plus")}>{m.support_reminder_plus()}</a>
			<button type="button" class="dismiss" onclick={dismiss}>{m.support_reminder_dismiss()}</button>
		</div>
	</aside>
{/if}

<style>
	.support-reminder {
		display: grid;
		gap: var(--spacing-s-2);
		padding: var(--spacing-s-3);
		border: 1px solid var(--color-rule);
		border-radius: var(--radius-control);
		background: var(--color-surface);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-1);
	}

	.dismiss {
		min-height: 44px;
		padding: 0 var(--spacing-s-2);
		color: var(--color-ink-2);
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
</style>
