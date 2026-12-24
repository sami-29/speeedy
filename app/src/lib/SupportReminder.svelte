<script lang="ts">
import { readPlusStatus, type Surface } from "@speeedy/contracts";
import { onMount } from "svelte";
import { deviceStorage, readJson, writeJson } from "#lib/device-storage.ts";
import { projects } from "#lib/house-projects.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { showPromotions } from "#lib/promotion-preference.ts";
import { chooseSupport } from "#lib/promotions.ts";
import { KOFI_URL } from "#lib/support.ts";
import { visitContext } from "#lib/visit.ts";

let { place = "session" }: { place?: "session" | "page" } = $props();

const TIP_KEY = "speeedy.support-dismissed";
const dismissalKey = (id: string) => `speeedy.promotion-dismissed.${id}`;
let surface = $state<Surface>("web");
let plus = $state<boolean | null>(null);
let closed = $state(false);
const message = $derived.by(() => {
	if (closed || plus === null) return null;
	const storage = deviceStorage();
	return chooseSupport({
		surface,
		place,
		plus,
		optedIn: $showPromotions,
		tipDismissed: readJson(storage, TIP_KEY) === 1,
		dismissed: projects
			.filter(({ id }) => readJson(storage, dismissalKey(id)) === 1)
			.map(({ id }) => id),
		promotions: projects,
	});
});

onMount(async () => {
	if (place === "page" && !projects.length) return;
	surface = visitContext().surface;
	if (surface !== "twa") plus = await readPlusStatus(fetch);
});

function dismiss() {
	if (!message) return;
	writeJson(
		deviceStorage(),
		message === "tip" ? TIP_KEY : dismissalKey(message.id),
		1,
	);
	closed = true;
}
</script>

{#if message === "tip"}
	<aside class="support-reminder" aria-label={m.nav_support()}>
		<p class="text-sm text-ink-2">{m.support_reminder_text()}</p>
		<div class="actions">
			<a class="button-primary" href={KOFI_URL} rel="noopener">{m.support_reminder_kofi()}</a>
			<a class="segment" href={localizeHref("/plus")}>{m.support_reminder_plus()}</a>
			<button type="button" class="dismiss" onclick={dismiss}>{m.support_reminder_dismiss()}</button>
		</div>
	</aside>
{:else if message}
	<aside class="promotion text-sm text-ink-2" class:support-reminder={place === "session"} aria-label={m.promotion_label()}>
		<p>{m.promotion_label()}:
			<a class="underline" href={message.link} rel="noreferrer">{message.name}</a>.
			{message.text}
		</p>
		<button type="button" class="dismiss" onclick={dismiss}>{m.support_reminder_dismiss()}</button>
	</aside>
{/if}

<style>
	.promotion {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-1);
		overflow-wrap: anywhere;
	}
	.promotion:not(.support-reminder) {
		margin-top: var(--spacing-s-3);
		border-top: 1px solid var(--color-rule);
	}
	.promotion .dismiss {
		flex: none;
		padding-inline: var(--spacing-s-1);
	}
	.dismiss:hover {
		color: var(--color-red-ink);
	}
	.support-reminder {
		display: grid;
		gap: var(--spacing-s-2);
		padding: var(--spacing-s-3);
		border: 1px solid var(--color-rule);
		border-radius: var(--radius-control);
		background: var(--color-paper);
	}

	.promotion.support-reminder {
		justify-items: start;
		gap: 0;
		padding: var(--spacing-s-2);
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
