<script lang="ts">
import { PLANS, type Surface } from "@speeedy/contracts";
import { onMount } from "svelte";
import { PLUS_ON_SALE } from "#lib/legal/status.ts";
import { m } from "#lib/paraglide/messages.js";
import { plusOffer } from "#lib/support.ts";
import { onSync, type SyncSummary, syncSummary } from "#lib/sync/events.ts";
import { readConsent, saveConsent } from "#lib/sync/transport.ts";
import { visitContext } from "#lib/visit.ts";
import VoiceHours from "#lib/voice/VoiceHours.svelte";
import {
	readVoiceHours,
	type VoiceHours as Usage,
} from "#lib/voice/voice-hours.ts";
import {
	ACCOUNT_EXPORT_PATH,
	type AccountResult,
	confirmEmailChange,
	type EmailChangeResult,
	type EmailCodeResult,
	openPortal,
	readAccount,
	type SignInItem,
	sendEmailChangeCode,
	signOut,
	signOutEverywhere,
} from "./client.ts";

// Ticket 47: the Account part of /account, above the reading Profile. It shows only to a
// signed-in reader; signing out ends the Sign-in on the server and leaves the device's data.

let account = $state.raw<AccountResult | null>(null);
let billing = $state(false);
let hours = $state.raw<Usage>();
let busy = $state(false);
/** Said after signing out, outside the section that goes away. */
let note = $state("");
let problem = $state("");
let changed = $state("");
let step = $state<"email" | "code">("email");
let newEmail = $state("");
let code = $state("");
/**
 * Sync's state for this Account: `on` shows [Turn Sync off]; `off` shows the note that the
 * server copy is gone and [Turn Sync back on]. Null shows nothing: no Plus, no answer yet, or
 * "Not now", which the consent screen handles.
 */
let sync = $state<"on" | "off" | null>(null);
let syncProblem = $state("");
/** The Account the Sync setting was read for. */
let syncAccount: string | undefined;
/** Room used, the last document kept here and the texts downloading (ticket 55). */
let summary = $state.raw<SyncSummary>(syncSummary());
onMount(() =>
	onSync(() => {
		summary = syncSummary();
	}),
);

const { syncBytes, syncDocumentBytes } = PLANS.plus.limits;
const limitLabel = `${syncBytes / 1_000_000_000} GB`;
const documentLimitLabel = `${syncDocumentBytes / 1_000_000} MB`;
const gigabytes = new Intl.NumberFormat(undefined, {
	maximumFractionDigits: 1,
});
/** The meter shows past this share of the room; below it the sentence is enough. */
const SHOW_METER_FROM = 0.8;
const usedShare = $derived(
	summary.usedBytes === null ? 0 : Math.min(1, summary.usedBytes / syncBytes),
);

onMount(async () => {
	// The Android app carries no payment UI, so no billing portal (Google Play's policy).
	billing = plusOffer(visitContext().surface, PLUS_ON_SALE).portal;
	account = await readAccount();
	if (account.kind !== "signed_in") return;
	void readVoiceHours().then((value) => {
		hours = value;
	});
	const status = await readConsent(fetch);
	if (typeof status === "string") return;
	// The settings shown are this Account's: a change to them names it.
	syncAccount = status.account;
	if (status.sync && status.consent === "on") sync = "on";
});

/** Sync reads the gate again: it stops when the Account is signed out or turned Sync off. */
const restartSync = () =>
	void import("#lib/sync/instance.ts").then((sync) => sync.restartSync());

/** Turning Sync off deletes the server copy (the Worker wipes it); on starts it again. */
async function setSync(consent: "on" | "off") {
	busy = true;
	syncProblem = "";
	const saved =
		syncAccount !== undefined &&
		(await saveConsent(fetch, consent, syncAccount));
	busy = false;
	if (!saved) {
		syncProblem = m.account_sync_failed();
		return;
	}
	sync = consent;
	restartSync();
}

const SURFACE_NAMES: Record<Surface, () => string> = {
	web: m.account_surface_web,
	pwa: m.account_surface_pwa,
	twa: m.account_surface_twa,
	"share-link": m.account_surface_share_link,
};

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function signedOut() {
	account = { kind: "signed_out" };
	note = m.account_signed_out();
	sync = null;
	restartSync();
}

async function end(item: SignInItem) {
	busy = true;
	problem = "";
	const result = await signOut(item.current ? undefined : item.id);
	busy = false;
	if (result === "failed") problem = m.account_sign_in_failed();
	else if (item.current) signedOut();
	else account = await readAccount();
}

async function endEverywhere() {
	busy = true;
	problem = "";
	const result = await signOutEverywhere();
	busy = false;
	if (result === "failed") problem = m.account_sign_in_failed();
	else signedOut();
}

const EMAIL_PROBLEMS: Record<
	Exclude<
		EmailCodeResult | EmailChangeResult,
		"sent" | "changed" | "signed_out"
	>,
	() => string
> = {
	taken: m.account_email_taken,
	same: m.account_email_same,
	invalid: m.account_sign_in_invalid_email,
	rate_limited: m.account_sign_in_rate_limited,
	mail_failed: m.account_sign_in_mail_failed,
	wrong_code: m.account_sign_in_wrong_code,
	failed: m.account_sign_in_failed,
};

async function sendCode(event: SubmitEvent) {
	event.preventDefault();
	busy = true;
	problem = "";
	changed = "";
	const result = await sendEmailChangeCode(newEmail.trim());
	busy = false;
	if (result === "sent") step = "code";
	else if (result === "signed_out") signedOut();
	else problem = EMAIL_PROBLEMS[result]();
}

async function confirm(event: SubmitEvent) {
	event.preventDefault();
	busy = true;
	problem = "";
	const email = newEmail.trim();
	const result = await confirmEmailChange(email, code.trim());
	busy = false;
	if (result === "changed") {
		changed = m.account_email_changed({ email });
		step = "email";
		newEmail = "";
		code = "";
		account = await readAccount();
	} else if (result === "signed_out") signedOut();
	else problem = EMAIL_PROBLEMS[result]();
}

async function manageBilling() {
	busy = true;
	problem = "";
	const result = await openPortal();
	busy = false;
	if (result.kind === "redirect") location.assign(result.url);
	else if (result.kind === "signed_out") signedOut();
	else if (result.kind === "no_subscription")
		problem = m.account_billing_none();
	else problem = m.account_billing_failed();
}
</script>

<div aria-live="polite">
	{#if note}
		<p class="note" role="status">{note}</p>
	{/if}
</div>

{#if account?.kind === "signed_in"}
	<section class="account" aria-labelledby="account-heading">
		<div class="head">
			<h2 id="account-heading">{m.account_title()}</h2>
			<p class="muted">{m.account_signed_in_as({ email: account.email })}</p>
		</div>

		<div class="part">
			<h3>{m.account_sign_ins_title()}</h3>
			<ul class="sign-ins">
				{#each account.signIns as item (item.id)}
					<li>
						<div>
							<span class="name">{SURFACE_NAMES[item.surface]()}</span>
							{#if item.current}
								<span class="here">{m.account_this_device()}</span>
							{/if}
							<span class="muted when"
								>{m.account_last_used({ date: day.format(item.lastUsedAt) })}</span
							>
						</div>
						<button class="text-button" type="button" disabled={busy} onclick={() => end(item)}
							>{m.account_sign_out()}</button
						>
					</li>
				{/each}
			</ul>
			<button class="text-button" type="button" disabled={busy} onclick={endEverywhere}
				>{m.account_sign_out_everywhere()}</button
			>
		</div>

		<details class="part">
			<summary>{m.account_email_change()}</summary>
			<form class="steps" onsubmit={sendCode} hidden={step !== "email"}>
				<label class="label" for="account-new-email">{m.account_email_new()}</label>
				<input
					id="account-new-email"
					class="input"
					type="email"
					autocomplete="email"
					required
					bind:value={newEmail}
				/>
				<button class="button-primary" type="submit" disabled={busy}
					>{m.account_sign_in_send()}</button
				>
			</form>
			{#if step === "code"}
				<form class="steps" onsubmit={confirm}>
					<p role="status">{m.account_sign_in_sent({ email: newEmail.trim() })}</p>
					<label class="label" for="account-email-code">{m.account_sign_in_code()}</label>
					<input
						id="account-email-code"
						class="input numeral"
						type="text"
						inputmode="numeric"
						autocomplete="one-time-code"
						pattern={"[0-9]{6}"}
						maxlength="6"
						required
						bind:value={code}
					/>
					<button class="button-primary" type="submit" disabled={busy}
						>{m.account_email_confirm()}</button
					>
				</form>
			{/if}
			<p class="muted">{m.account_email_note()}</p>
		</details>
		{#if changed}
			<p role="status">{changed}</p>
		{/if}

		{#if sync}
			<div class="part" data-testid="account-sync">
				<h3>{m.account_sync_title()}</h3>
				<div aria-live="polite">
					<p class="muted" role="status">
						{sync === "on" ? m.account_sync_on() : m.account_sync_off()}
					</p>
				</div>
				{#if sync === "on" && summary.download}
					{@const { done, total } = summary.download}
					<div class="meter-row" data-testid="account-sync-download">
						<p class="muted" id="sync-download-label">
							{m.account_sync_downloading({ done, total })}
						</p>
						<div
							class="track"
							role="progressbar"
							aria-labelledby="sync-download-label"
							aria-valuemin={0}
							aria-valuemax={total}
							aria-valuenow={done}
						>
							<div class="fill" style:transform="scaleX({total > 0 ? done / total : 0})"></div>
						</div>
					</div>
				{/if}
				{#if sync === "on" && summary.usedBytes !== null}
					<div class="meter-row" data-testid="account-sync-storage">
						<p class="muted" id="sync-storage-label">
							{m.account_sync_used({
								used: gigabytes.format(summary.usedBytes / 1_000_000_000),
								limit: limitLabel,
							})}
						</p>
						{#if usedShare >= SHOW_METER_FROM}
							<div
								class="track"
								role="meter"
								aria-labelledby="sync-storage-label"
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={Math.round(usedShare * 100)}
							>
								<div class="fill" style:transform="scaleX({usedShare})"></div>
							</div>
						{/if}
						{#if summary.keptHere === "full"}
							<p class="muted">{m.account_sync_full({ limit: limitLabel })}</p>
						{:else if summary.keptHere === "too-big"}
							<p class="muted">{m.account_sync_too_big({ limit: documentLimitLabel })}</p>
						{/if}
					</div>
				{/if}
				{#if sync === "on"}
					<button class="text-button" type="button" disabled={busy} onclick={() => setSync("off")}
						>{m.account_sync_turn_off()}</button
					>
				{:else}
					<button class="text-button" type="button" disabled={busy} onclick={() => setSync("on")}
						>{m.account_sync_turn_on()}</button
					>
				{/if}
				{#if syncProblem}
					<p class="problem" role="alert">{syncProblem}</p>
				{/if}
			</div>
		{/if}

		{#if billing || hours}
			<div class="part">
				{#if hours}<VoiceHours {hours} />{/if}
				{#if billing}
				<button class="text-button" type="button" disabled={busy} onclick={manageBilling}
					>{m.account_billing()}</button
				>
				{/if}
			</div>
		{/if}

		<div class="part">
			<a class="link" href={ACCOUNT_EXPORT_PATH} download="speeedy-data.json"
				>{m.account_export()}</a
			>
			<a class="link" href="/account/delete">{m.account_delete_link()}</a>
		</div>

		<div aria-live="assertive">
			{#if problem}
				<p class="problem" role="alert">{problem}</p>
			{/if}
		</div>
	</section>
{:else if account?.kind === "signed_out" && PLUS_ON_SALE}
	<p class="muted signed-out">
		{m.plus_have_it()}
		<a class="link" href="/account/sign-in?next=/account">{m.plus_sign_in()}</a>
	</p>
{/if}

<style>
	.account {
		display: grid;
		gap: 1.25rem;
		padding-block: 1.75rem;
		border-top: 1px solid var(--color-rule);
	}

	h2 {
		font-size: 1.125rem;
		font-weight: 700;
		letter-spacing: -0.015em;
	}

	h3 {
		font-size: 1rem;
		font-weight: 700;
	}

	.head,
	.part,
	.steps {
		display: grid;
		gap: 0.5rem;
		justify-items: start;
	}

	.muted {
		color: var(--color-ink-2);
		font-size: 0.9375rem;
		line-height: 1.45;
	}

	.sign-ins {
		display: grid;
		width: 100%;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.sign-ins li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.25rem 1rem;
		padding-block: 0.625rem;
		border-bottom: 1px solid var(--color-rule);
	}

	.sign-ins li > div {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25rem 0.625rem;
	}

	.name {
		font-weight: 600;
	}

	.here {
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--color-ink);
		padding-inline: 0.375rem;
		border: 1px solid var(--color-rule);
		border-radius: 0.25rem;
	}

	summary {
		cursor: pointer;
		font-weight: 600;
		min-height: 2.75rem;
		display: flex;
		align-items: center;
	}

	.steps {
		gap: var(--spacing-s-2);
		max-width: 28rem;
	}

	.steps[hidden] {
		display: none;
	}

	.input {
		width: 100%;
		min-height: 52px;
		padding: var(--spacing-s-1) var(--spacing-s-2);
		background: var(--color-paper);
		color: var(--color-ink);
		border: 2px solid var(--color-ink);
		border-radius: 0;
		font: inherit;
	}

	.button-primary {
		min-height: 52px;
		cursor: pointer;
	}

	.button-primary:disabled {
		background: var(--color-paper-2);
		color: var(--color-ink-3);
		cursor: default;
	}

	/* A text action: underlined like a link, with a 44px target. */
	.text-button {
		min-height: 44px;
		padding: 0;
		background: none;
		border: 0;
		color: var(--link-color);
		font: inherit;
		text-decoration: underline;
		text-underline-offset: 0.2em;
		cursor: pointer;
	}

	.text-button:hover {
		color: var(--color-red-ink);
	}

	.text-button:disabled {
		color: var(--color-ink-3);
		cursor: default;
	}

	.problem {
		font-weight: 600;
	}

	.meter-row {
		display: grid;
		gap: 0.375rem;
	}

	/* The Listen download bar's meter, in ink: red marks only the reading position. */
	.track {
		width: min(12rem, 40vw);
		height: 8px;
		background: var(--color-rule);
		overflow: hidden;
	}

	.fill {
		height: 100%;
		background: var(--color-ink);
		transform-origin: left;
		transition: transform 200ms var(--ease-out);
	}

	@media (prefers-reduced-motion: reduce) {
		.fill {
			transition: none;
		}
	}

	.note,
	.signed-out {
		padding-block: 1rem;
		border-top: 1px solid var(--color-rule);
	}
</style>
