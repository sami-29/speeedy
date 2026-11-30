<script lang="ts">
import {
	choiceValues,
	FEEDBACK_AREA_CHOICES,
	FEEDBACK_MESSAGE_MAX,
	FEEDBACK_TOPIC_CHOICES,
	type FeedbackArea,
	type FeedbackResult,
	type FeedbackTopic,
	pageviewFor,
} from "@speeedy/contracts";
import { onMount } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { deLocalizeUrl } from "#lib/paraglide/runtime.js";
import { AREA_COPY, TOPIC_COPY } from "#lib/surveys/copy.ts";
import { sendFeedback } from "#lib/telemetry.ts";
import { APP_VERSION } from "#lib/version.ts";
import { visitContext } from "#lib/visit.ts";
import { page } from "$app/state";

// The feedback form, as a full sheet of the poster over the page it was opened from, so the
// reader keeps their place. Anonymous: it has no email field. What is sent beside the
// message is shown, and nothing else is.

const ISSUES_URL = "https://github.com/sami-29/speeedy/issues/new";

let { onclose }: { onclose: () => void } = $props();

const uid = $props.id();
const email = m.legal_contact_email();

// Where the reader was when they opened it: the route pattern only, as pageviews have it.
const route = pageviewFor(deLocalizeUrl(page.url).pathname).properties.route;
const surface = visitContext().surface;

let dialog: HTMLDialogElement;
let topic = $state<FeedbackTopic>();
let area = $state<FeedbackArea>();
let message = $state("");
// The honeypot. Readers never see it, so anything in it came from a bot.
let website = $state("");
let sending = $state(false);
let result = $state<FeedbackResult>();

onMount(() => dialog.showModal());

async function submit(event: SubmitEvent) {
	event.preventDefault();
	const text = message.trim();
	if (sending || !topic || !area || text === "") return;
	sending = true;
	result = undefined;
	result = await sendFeedback(
		{ topic, area, message: text, app_version: APP_VERSION, route, surface },
		website,
	);
	sending = false;
}
</script>

<!-- Keys typed here are the form's own: the reader behind it must not act on them. -->
<dialog
	bind:this={dialog}
	{onclose}
	onkeydown={(event) => event.stopPropagation()}
	aria-labelledby="{uid}-title"
>
	<form class="poster py-s-5" onsubmit={submit}>
		<h2 class="headline poster-head" id="{uid}-title">{m.feedback_title()}</h2>
		<div class="grid content-start gap-s-4">
			{#if result !== "sent"}
				<p class="lead max-w-[52ch]">{m.feedback_lead()}</p>

				<div class="rule-heavy pt-s-2">
					<fieldset>
					<legend class="label">{m.feedback_topic_question()}</legend>
					<div class="flex flex-wrap gap-x-s-3">
						{#each choiceValues(FEEDBACK_TOPIC_CHOICES) as value (value)}
							<label class="choice label">
								<input type="radio" name="topic" {value} required bind:group={topic} />
								{TOPIC_COPY[value]()}
							</label>
						{/each}
					</div>
				</fieldset>
				</div>

				<div class="rule-2 pt-s-2">
					<fieldset>
					<legend class="label">{m.feedback_area_question()}</legend>
					<div class="flex flex-wrap gap-x-s-3">
						{#each choiceValues(FEEDBACK_AREA_CHOICES) as value (value)}
							<label class="choice label">
								<input type="radio" name="area" {value} required bind:group={area} />
								{AREA_COPY[value]()}
							</label>
						{/each}
					</div>
				</fieldset>
				</div>

				<div class="rule-2 grid gap-s-1 pt-s-2">
					<label class="label" for="{uid}-message">{m.feedback_message_question()}</label>
					<textarea
						id="{uid}-message"
						class="min-h-40 w-full border-2 border-ink bg-paper p-s-2 text-ink"
						maxlength={FEEDBACK_MESSAGE_MAX}
						required
						aria-describedby="{uid}-hint"
						bind:value={message}
					></textarea>
					<p class="caption text-ink-2" id="{uid}-hint">{m.feedback_message_hint()}</p>
				</div>

				<div class="trap" aria-hidden="true">
					<input type="text" name="website" tabindex="-1" autocomplete="off" bind:value={website} />
				</div>

			{/if}

			<!-- One row: what goes with the message, then what became of it. -->
			<div class="grid gap-s-1">
				{#if result !== "sent"}
					<p class="caption text-ink-2">
						{m.feedback_attached({ version: APP_VERSION, route, surface })}
					</p>
				{/if}
				<div aria-live="polite">
					{#if result === "sent"}
						<p class="lead" role="status">{m.feedback_thanks()}</p>
					{/if}
				</div>
				{#if result === "rate_limited" || result === "failed"}
					<p class="label text-red-ink" role="alert">
						{result === "rate_limited" ? m.feedback_rate_limited() : m.feedback_failed()}
					</p>
				{/if}
			</div>

			<p class="label max-w-[52ch]">
				{m.feedback_reply_before()}
				<a class="link" href={ISSUES_URL} target="_blank" rel="noreferrer">{m.feedback_reply_issue()}</a>
				{m.feedback_reply_or()}
				<a class="link" href="mailto:{email}">{m.feedback_reply_email()}</a>{m.feedback_reply_after()}
			</p>

			<div class="flex flex-wrap items-center gap-s-2">
				{#if result !== "sent"}
					<button type="submit" class="button-primary" disabled={sending}>
						{sending ? m.feedback_sending() : m.feedback_send()}
					</button>
				{/if}
				<button type="button" class="segment border-2 border-ink" onclick={() => dialog.close()}>
					{m.feedback_close()}
				</button>
			</div>
		</div>
	</form>
</dialog>

<style>
	/* A whole sheet of paper: nothing floats and nothing shows through. */
	dialog {
		width: 100%;
		max-width: 100%;
		height: 100dvh;
		max-height: 100dvh;
		margin: 0;
		padding: 0;
		border: 0;
		background: var(--color-paper);
		color: var(--color-ink);
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	fieldset {
		min-width: 0;
	}

	textarea {
		border-radius: var(--radius-control);
		caret-color: var(--color-accent);
		font: inherit;
		resize: vertical;
	}

	.link {
		text-decoration: underline;
		text-decoration-thickness: 2px;
		text-underline-offset: 0.2em;
	}

	.link:hover {
		color: var(--color-red-ink);
	}

	/* Off the page and out of the tab order, not display: none, which bots skip. */
	.trap {
		position: absolute;
		left: -10000px;
		width: 1px;
		height: 1px;
		overflow: hidden;
	}
</style>
