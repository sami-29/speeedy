<script lang="ts">
import { PLANS, type Surface } from "@speeedy/contracts";
import { onMount, tick } from "svelte";
import { PLUS_ON_SALE } from "#lib/legal/status.ts";
import { library } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import { plusOffer } from "#lib/support.ts";
import {
	forgetSyncStatus,
	onSync,
	type SyncProblem,
	type SyncSummary,
	savedStatus,
	syncSummary,
} from "#lib/sync/events.ts";
import SyncConsent from "#lib/sync/SyncConsent.svelte";
import {
	type PlusEnded,
	readConsent,
	saveConsent,
} from "#lib/sync/transport.ts";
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
	onSync((event) => {
		summary = syncSummary();
		// Signed out from elsewhere, or the Account is gone: this page is signed out now.
		if (
			event.kind === "outcome" &&
			event.outcome.status === "unavailable" &&
			event.outcome.reason === "signed-out" &&
			account?.kind === "signed_in"
		) {
			account = { kind: "signed_out" };
			sync = null;
		}
	}),
);
/** Plus ended: Sync is paused, and the synced copy is kept until then (ticket 56). */
let paused = $state.raw<PlusEnded | null>(null);
/** When this device last synced for the Account shown, from an earlier visit. */
let saved = $state.raw(savedStatus());
/** The clock "Last synced …" is counted from, moved on every minute. */
let now = $state(Date.now());
onMount(() => {
	const timer = window.setInterval(() => {
		now = Date.now();
	}, 60_000);
	return () => window.clearInterval(timer);
});
/** The one status line's state: the last pass's, or Plus ended as the consent read says. */
const syncState = $derived<SyncProblem | null>(
	summary.problem ?? (paused ? { kind: "plus-ended", ...paused } : null),
);
const lastSynced = $derived(
	summary.lastSyncedAt ??
		(saved !== null && saved.account === syncAccount
			? saved.lastSyncedAt
			: null),
);
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "always" });
/** "4 minutes ago", "3 hours ago", "2 days ago": never less than a minute. */
function ago(at: number): string {
	const minutes = Math.max(1, Math.round((now - at) / 60_000));
	if (minutes < 60) return relative.format(-minutes, "minute");
	const hours = Math.round(minutes / 60);
	if (hours < 24) return relative.format(-hours, "hour");
	return relative.format(-Math.round(hours / 24), "day");
}
const shortDay = new Intl.DateTimeFormat(undefined, {
	day: "numeric",
	month: "short",
});
let syncing = $state(false);
/** Sync now: a pass, or the one already running. */
async function syncNow() {
	syncing = true;
	await import("#lib/sync/instance.ts")
		.then((sync) => sync.pullSync())
		.catch(() => null);
	syncing = false;
}
/** Turning Sync off asks once; turning it on again shows the consent screen. */
let offDialog = $state<HTMLDialogElement>();
let offCancel = $state<HTMLButtonElement>();
let consentOpen = $state(false);
/** Sign-out's "Also remove my synced Library from this device", unchecked. */
let removeLibrary = $state(false);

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

/** A quick answer shows no loading line; one slower than this says it is loading. */
const SLOW_MS = 500;
/** A request still unanswered after this is given up on, so the reader can try again. */
const GIVE_UP_MS = 15_000;
/** The Account read in flight: a newer one aborts it, and its answer is then dropped. */
let reading: AbortController | undefined;
let loading = $state(false);
let slow = $state(false);
/** Failed answers so far: each one is said again, even with the same words. */
let failures = $state(0);
/** Voice Hours and the Sync setting are read once, for the first signed-in answer. */
let signedInRead = false;
let retryLoad = $state<HTMLButtonElement>();
let accountHeading = $state<HTMLElement>();
let signInLink = $state<HTMLAnchorElement>();

/** Reads the Account. A failed read leaves the page saying so, never signed out. */
async function loadAccount() {
	reading?.abort();
	const control = new AbortController();
	reading = control;
	loading = true;
	slow = false;
	const slowTimer = window.setTimeout(() => {
		if (reading === control) slow = true;
	}, SLOW_MS);
	const giveUp = window.setTimeout(() => control.abort(), GIVE_UP_MS);
	const result = await readAccount((input, init) =>
		fetch(input, { ...init, signal: control.signal }),
	);
	window.clearTimeout(slowTimer);
	window.clearTimeout(giveUp);
	if (reading !== control) return;
	reading = undefined;
	// Try again keeps focus: on its button, or where the answer puts the reader next.
	const fromRetry =
		retryLoad !== undefined && document.activeElement === retryLoad;
	loading = false;
	slow = false;
	account = result;
	if (result.kind === "failed") failures += 1;
	if (fromRetry && result.kind !== "failed") {
		await tick();
		(result.kind === "signed_in" ? accountHeading : signInLink)?.focus();
	}
	if (result.kind === "signed_in" && !signedInRead) {
		signedInRead = true;
		await readSignedIn();
	}
}

onMount(() => {
	// The Android app carries no payment UI, so no billing portal (Google Play's policy).
	billing = plusOffer(visitContext().surface, PLUS_ON_SALE).portal;
	void loadAccount();
	return () => {
		reading?.abort();
		reading = undefined;
	};
});

type SignedIn = Extract<AccountResult, { kind: "signed_in" }>;

/**
 * Reads the Account again after a change the server accepted. If that read fails, the page
 * stays, with the change made here: it must not vanish, nor show what is no longer true.
 */
async function readAgain(change: (was: SignedIn) => SignedIn) {
	const was = account;
	const next = await readAccount();
	account =
		next.kind === "failed" && was?.kind === "signed_in" ? change(was) : next;
}

/** What a signed-in page reads besides the Account: Voice Hours and the Sync setting. */
async function readSignedIn() {
	void readVoiceHours().then((value) => {
		hours = value;
	});
	const status = await readConsent(fetch);
	if (typeof status === "string") return;
	// The settings shown are this Account's: a change to them names it.
	syncAccount = status.account;
	saved = savedStatus();
	if (status.sync && status.consent === "on") sync = "on";
	// Plus ended with Sync on: paused, not off. The server copy is kept for now.
	if (!status.sync && status.consent === "on" && status.plusEnded) {
		sync = "on";
		paused = status.plusEnded;
	}
}

/** Sync reads the gate again: it stops when the Account is signed out or turned Sync off. */
const restartSync = () =>
	void import("#lib/sync/instance.ts").then((sync) => sync.restartSync());

/**
 * Turning Sync off deletes the server copy at once (the Worker wipes it, texts included) and
 * leaves this device as it is; on again starts a fresh First sync.
 */
async function setSync(consent: "on" | "off"): Promise<boolean> {
	busy = true;
	syncProblem = "";
	const done =
		syncAccount !== undefined &&
		(await saveConsent(fetch, consent, syncAccount));
	busy = false;
	if (!done) {
		syncProblem = m.account_sync_failed();
		return false;
	}
	sync = consent;
	paused = null;
	restartSync();
	return true;
}

async function askTurnOff() {
	offDialog?.showModal();
	await tick();
	offCancel?.focus();
}

async function answerTurnOff(off: boolean) {
	offDialog?.close();
	if (off) await setSync("off");
}

/** The consent screen's answer when Sync is turned back on: "Not now" leaves it off. */
async function answerConsent(given: "on" | "off"): Promise<boolean> {
	if (given === "off") return true;
	return setSync("on");
}

const SURFACE_NAMES: Record<Surface, () => string> = {
	web: m.account_surface_web,
	pwa: m.account_surface_pwa,
	twa: m.account_surface_twa,
	"share-link": m.account_surface_share_link,
};

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** The last clear after a sign-out failed, so voice audio may still be saved on this device. */
let audioLeft = $state(false);
let noteLine = $state<HTMLParagraphElement>();

/** Clears the saved voice audio. True once it is gone; until then the reader can try again. */
async function clearAudio(): Promise<boolean> {
	audioLeft = !(await import("#lib/voice/audio-cache.ts")
		.then(({ voiceCache }) => voiceCache.clear())
		.then(
			() => true,
			() => false,
		));
	return !audioLeft;
}

async function clearAudioAgain() {
	busy = true;
	const cleared = await clearAudio();
	busy = false;
	if (!cleared) return;
	note = m.account_audio_removed();
	await tick();
	noteLine?.focus();
}

function signedOut(
	removal: Removal = { removed: false, extra: "", audio: false },
) {
	account = { kind: "signed_out" };
	// The audio was cleared before the session ended. Clear it again now it has: a Listen in
	// another tab could have saved a sentence while the sign-out was on its way (security L1).
	// Only then is it said to be removed, so a reader who leaves on that word leaves no audio.
	const lead = removal.removed
		? m.account_signed_out_removed()
		: m.account_signed_out();
	const say = () => {
		note = removal.extra ? `${lead} ${removal.extra}` : lead;
	};
	if (removal.audio) void clearAudio().then(say);
	else say();
	sync = null;
	// Signed out here on purpose: no "You were signed out on this device" line follows.
	forgetSyncStatus();
	saved = null;
	// What is made here from now on is nobody's, whatever the gate can be read as.
	void library()
		.setSignedIn(null)
		.catch(() => undefined)
		.then(restartSync);
}

/**
 * With the box ticked, before the session ends: a last pass, then this Account's synced
 * Library leaves this device, except what the account has not got yet. Says what stayed.
 */
type Removal = {
	removed: boolean;
	extra: string;
	/** The saved voice audio was cleared. */
	audio: boolean;
};
type RemoveProblem = "unreachable" | "audio_stuck";

async function removeSyncedHere(): Promise<Removal | RemoveProblem> {
	if (!removeLibrary || syncAccount === undefined || sync !== "on" || paused)
		return { removed: false, extra: "", audio: false };
	const forAccount = syncAccount;
	const removed = await import("#lib/sync/instance.ts")
		.then((sync) => sync.removeLibraryHere(forAccount))
		.catch(() => "unreachable" as const);
	if (removed === "unreachable" || removed === "audio_stuck") return removed;
	return {
		removed: removed.removed > 0,
		extra: removed.unsynced > 0 ? m.account_sign_out_kept_unsynced() : "",
		audio: true,
	};
}

type SignOut = () => ReturnType<typeof signOut>;
/**
 * The sign-out waiting for the reader's choice, because the Library could not be removed
 * first: signed out, they could not try again on what may be a shared device.
 */
let waitingSignOut = $state.raw<SignOut | null>(null);
/** Why the Library could not be removed. */
let removeProblem = $state<RemoveProblem>("unreachable");
let retryButton = $state<HTMLButtonElement>();

/** Ends this device's session with `request`. `anyway`: the synced Library may stay here. */
async function leave(request: SignOut, anyway = false) {
	busy = true;
	problem = "";
	waitingSignOut = null;
	const removal = anyway
		? {
				removed: false,
				extra:
					removeProblem === "audio_stuck"
						? m.account_sign_out_remove_audio_stuck()
						: m.account_sign_out_remove_unreachable(),
				audio: false,
			}
		: await removeSyncedHere();
	if (removal === "unreachable" || removal === "audio_stuck") {
		busy = false;
		removeProblem = removal;
		waitingSignOut = request;
		await tick();
		retryButton?.focus();
		return;
	}
	const result = await request();
	busy = false;
	if (result !== "failed") return signedOut(removal);
	problem = m.account_sign_in_failed();
	// Sync goes on, and brings back what was removed for the sign-out.
	if (removeLibrary)
		await import("#lib/sync/instance.ts")
			.then((sync) => sync.resumeSync())
			.catch(() => undefined);
}

async function end(item: SignInItem) {
	if (item.current) return leave(() => signOut(undefined));
	busy = true;
	problem = "";
	const result = await signOut(item.id);
	busy = false;
	if (result === "failed") problem = m.account_sign_in_failed();
	else
		await readAgain((was) => ({
			...was,
			signIns: was.signIns.filter(({ id }) => id !== item.id),
		}));
}

const endEverywhere = () => leave(() => signOutEverywhere());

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
		// The change signed every other device out.
		await readAgain((was) => ({
			...was,
			email,
			signIns: was.signIns.filter(({ current }) => current),
		}));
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
		<p class="note" role="status" tabindex="-1" bind:this={noteLine}>{note}</p>
	{/if}
</div>

{#if audioLeft}
	<div class="choice" data-testid="account-audio-left">
		<p class="problem" role="alert">{m.account_audio_left()}</p>
		<button type="button" class="button-primary" aria-disabled={busy} onclick={() => { if (!busy) void clearAudioAgain(); }}
			>{m.account_try_again()}</button
		>
	</div>
{/if}

{#if account?.kind === "signed_in"}
	<section class="account" aria-labelledby="account-heading">
		<div class="head">
			<h2 id="account-heading" tabindex="-1" bind:this={accountHeading}>{m.account_title()}</h2>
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
			<!-- Only while Sync runs: what is safe to remove is read from the account. -->
			{#if sync === "on" && paused === null}
				<label class="check">
					<input type="checkbox" bind:checked={removeLibrary} disabled={busy} />
					<span>{m.account_sign_out_remove()}</span>
				</label>
			{/if}
			<button class="text-button" type="button" disabled={busy} onclick={endEverywhere}
				>{m.account_sign_out_everywhere()}</button
			>
			<div aria-live="assertive">
				{#if waitingSignOut && removeLibrary}
					{@const request = waitingSignOut}
					<div class="choice" data-testid="account-remove-failed">
						<p class="problem" role="alert">
							{removeProblem === "audio_stuck"
								? m.account_sign_out_audio_stuck()
								: m.account_sign_out_remove_failed()}
						</p>
						<div class="flex flex-wrap items-center gap-s-2">
							<button
								type="button"
								class="button-primary"
								bind:this={retryButton}
								disabled={busy}
								onclick={() => leave(request)}>{m.account_try_again()}</button
							>
							<button
								type="button"
								class="segment border-2 border-ink"
								disabled={busy}
								onclick={() => leave(request, true)}>{m.account_sign_out_anyway()}</button
							>
						</div>
					</div>
				{/if}
			</div>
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
				<!-- One status line: every state replaces it rather than stacking (ticket 56). -->
				<div aria-live="polite" data-testid="account-sync-status">
					{#if sync === "off"}
						<p class="muted" role="status">{m.account_sync_off()}</p>
					{:else if syncState?.kind === "plus-ended"}
						<p class="muted" role="status">
							{m.account_sync_plus_ended({
								ended: shortDay.format(syncState.endedAt),
								kept: shortDay.format(syncState.keptUntil),
							})}
							{#if billing}
								<a class="link" href="/plus">{m.account_sync_resubscribe()}</a>
							{/if}
						</p>
					{:else if syncState?.kind === "update"}
						<p class="problem" role="alert">{m.account_sync_update()}</p>
					{:else if syncState?.kind === "unreachable"}
						<p class="muted" role="status">
							{lastSynced === null
								? m.account_sync_unreachable_never()
								: m.account_sync_unreachable({ ago: ago(lastSynced) })}
						</p>
					{:else if lastSynced !== null}
						<p class="muted" role="status">
							{m.account_sync_last({ ago: ago(lastSynced) })} ·
							<button
								class="text-button"
								type="button"
								disabled={busy || syncing}
								onclick={syncNow}>{m.account_sync_now()}</button
							>
						</p>
					{:else}
						<p class="muted" role="status">{m.account_sync_on()}</p>
					{/if}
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
					<button class="text-button" type="button" disabled={busy} onclick={askTurnOff}
						>{m.account_sync_turn_off()}</button
					>
				{:else}
					<button
						class="text-button"
						type="button"
						disabled={busy}
						onclick={() => (consentOpen = true)}>{m.account_sync_turn_on()}</button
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
{:else if account?.kind === "signed_out" && saved !== null}
	<!-- This device was syncing when its session ended elsewhere: its changes are held. -->
	<p class="problem signed-out" role="alert" data-testid="account-sync-signed-out">
		{m.account_sync_signed_out()}
		<a class="link" href="/account/sign-in?next=/account" bind:this={signInLink}
			>{m.plus_sign_in()}</a
		>
	</p>
{:else if account?.kind === "signed_out" && PLUS_ON_SALE}
	<p class="muted signed-out">
		{m.plus_have_it()}
		<a class="link" href="/account/sign-in?next=/account" bind:this={signInLink}
			>{m.plus_sign_in()}</a
		>
	</p>
{/if}

<!-- Loading (only once it is slow) and failed: never the signed-out line, which needs an answer. -->
<div aria-live="polite">
	{#if (loading && slow) || account?.kind === "failed"}
		<p class="muted signed-out" data-testid="account-state">
			{#if loading && slow}
				{m.account_loading()}
			{:else}
				{#key failures}<span>{m.account_load_failed()}</span>{/key}
			{/if}
			{#if account?.kind === "failed"}
				<button
					type="button"
					class="text-button"
					bind:this={retryLoad}
					onclick={() => void loadAccount()}>{m.account_try_again()}</button
				>
			{/if}
		</p>
	{/if}
</div>

<dialog
	bind:this={offDialog}
	onkeydown={(event) => event.stopPropagation()}
	aria-labelledby="sync-off-confirm"
	data-testid="sync-off-confirm"
>
	<div class="page-column py-s-5 grid content-start gap-s-4">
		<h2 class="headline max-w-[24ch]" id="sync-off-confirm">{m.account_sync_off_confirm()}</h2>
		<div class="flex flex-wrap items-center gap-s-2">
			<button type="button" class="button-primary" onclick={() => answerTurnOff(true)}
				>{m.account_sync_turn_off()}</button
			>
			<button
				type="button"
				class="segment border-2 border-ink"
				bind:this={offCancel}
				onclick={() => answerTurnOff(false)}>{m.library_cancel()}</button
			>
		</div>
	</div>
</dialog>

{#if consentOpen}
	<SyncConsent onanswer={answerConsent} onclose={() => (consentOpen = false)} />
{/if}

<style>
	.account {
		display: grid;
		gap: 1.25rem;
		padding-block: 1.75rem;
		border-top: 1px solid var(--color-rule);
	}

	.account h2 {
		font-size: 1.125rem;
		font-weight: 700;
		letter-spacing: -0.015em;
	}

	h3 {
		font-size: var(--type-label);
		font-weight: 700;
	}

	.head,
	.steps {
		display: grid;
		gap: 0.5rem;
		justify-items: start;
	}

	.part {
		display: grid;
		gap: 0.75rem;
		justify-items: start;
		width: 100%;
		padding: 1.25rem;
		border: 1px solid var(--color-rule);
		border-radius: var(--radius-control);
		background: var(--color-surface);
	}

	.part:last-of-type {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 1rem;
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

	.choice {
		display: grid;
		gap: 0.75rem;
		padding-block: 0.5rem;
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

	.check {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		min-height: 44px;
		cursor: pointer;
	}

	.check input {
		flex: none;
		width: 24px;
		height: 24px;
		margin: 0;
		accent-color: var(--color-ink);
	}

	.note,
	.signed-out {
		padding-block: 1rem;
		border-top: 1px solid var(--color-rule);
	}
</style>
