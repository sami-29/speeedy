<script lang="ts">
import {
	type PlusLine,
	readPlusStatus,
	type Surface,
} from "@speeedy/contracts";
import { onMount } from "svelte";
import { projects } from "#lib/house-projects.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import {
	dismissPromotion,
	dismissTip,
	promotionDismissed,
	readAllPlusLineHistory,
	recordPlusLineClosed,
	recordPlusLineShown,
	showPromotions,
	tipDismissed,
} from "#lib/promotion-storage.ts";
import { chooseSupport, localDayNumber } from "#lib/promotions.ts";
import { KOFI_URL } from "#lib/support.ts";
import { trackEvent } from "#lib/telemetry.ts";
import { visitContext } from "#lib/visit.ts";

let {
	place = "session",
	listen = false,
	readTexts = 0,
	ondismiss,
}: {
	place?: "session" | "page";
	listen?: boolean;
	readTexts?: number;
	ondismiss: () => void;
} = $props();

const today = () => localDayNumber(Date.now());

let surface = $state<Surface>("web");
let plus = $state<boolean | null>(null);
let closed = $state(false);
let fetched = false;

const message = $derived.by(() => {
	if (closed || plus === null) return null;
	return chooseSupport({
		surface,
		place,
		plus,
		optedIn: $showPromotions,
		tipDismissed: tipDismissed(),
		dismissed: projects
			.filter(({ id }) => promotionDismissed(id))
			.map(({ id }) => id),
		promotions: projects,
		day: today(),
		listen,
		readTexts,
		plusLineHistory: readAllPlusLineHistory(),
	});
});

const plusLine = $derived(
	message && typeof message === "object" && "kind" in message
		? message.line
		: null,
);

async function loadPlan() {
	if (fetched) return;
	fetched = true;
	surface = visitContext().surface;
	if (surface !== "twa") plus = await readPlusStatus(fetch);
}

onMount(() => {
	if (place === "page" && !projects.length && readTexts < 2) return;
	void loadPlan();
});

$effect(() => {
	if (place === "page" && readTexts >= 2 && !fetched) {
		void loadPlan();
	}
});

let reportedLine: PlusLine | null = null;
$effect(() => {
	if (plusLine && reportedLine !== plusLine) {
		reportedLine = plusLine;
		recordPlusLineShown(plusLine, today());
		trackEvent("plus_line_shown", { line: plusLine });
	}
});

function plusLineCopy(line: PlusLine): string {
	return line === "listen-voices"
		? m.plus_line_listen_voices()
		: m.plus_line_library_sync();
}

function dismiss() {
	if (!message) return;
	if (message === "tip") dismissTip();
	else if (typeof message === "object" && "kind" in message) {
		recordPlusLineClosed(message.line, today());
	} else {
		dismissPromotion(message.id);
	}
	closed = true;
	ondismiss();
}
</script>

{#if message === "tip"}
	<aside class="support-reminder" aria-label={m.nav_support()}>
		<p class="text-(length:--type-label) text-ink-2">{m.support_reminder_text()}</p>
		<div class="actions">
			<a class="button-primary" href={KOFI_URL} rel="noopener">{m.support_reminder_kofi()}</a>
			<a class="segment" href={localizeHref("/plus")}>{m.support_reminder_plus()}</a>
			<button type="button" class="dismiss" onclick={dismiss}>{m.support_reminder_dismiss()}</button>
		</div>
	</aside>
{:else if plusLine}
	<aside
		class="promotion plus-line text-(length:--type-label) text-ink-2"
		class:support-reminder={place === "session"}
		aria-label={m.nav_plus()}
		data-plus-line={plusLine}
	>
		<p>{plusLineCopy(plusLine)}</p>
		<div class="plus-actions">
			<a
				class="plus-link"
				href={localizeHref("/plus")}
				onclick={() => trackEvent("plus_line_pressed", { line: plusLine })}
			>{m.support_plus_link()}</a>
			<button type="button" class="dismiss" onclick={dismiss}>{m.support_reminder_dismiss()}</button>
		</div>
	</aside>
{:else if message && typeof message === "object" && "link" in message}
	<aside class="promotion text-(length:--type-label) text-ink-2" class:support-reminder={place === "session"} aria-label={m.promotion_label()}>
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
	.plus-line {
		flex-wrap: wrap;
		gap: var(--spacing-s-1) var(--spacing-s-2);
	}
	.promotion:not(.support-reminder) {
		margin-top: var(--spacing-s-3);
		border-top: 1px solid var(--color-rule);
	}
	.plus-line:not(.support-reminder) {
		padding-top: var(--spacing-s-1);
	}
	.promotion .dismiss {
		flex: none;
		padding-inline: var(--spacing-s-1);
	}
	.plus-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-2);
		flex: none;
	}
	.plus-link {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		color: var(--link-color);
		text-decoration: underline;
		text-decoration-thickness: 2px;
		text-underline-offset: 0.2em;
	}
	.plus-link:hover,
	.dismiss:hover {
		color: var(--color-red-ink);
	}
	.plus-link:focus-visible,
	.dismiss:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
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

	.plus-line.support-reminder {
		gap: var(--spacing-s-1);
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
		text-decoration-thickness: 2px;
		text-underline-offset: 0.2em;
		cursor: pointer;
	}
</style>
