<script lang="ts">
import { onMount, tick } from "svelte";
import {
	type SendCodeResult,
	sendCode,
	type VerifyResult,
	verifyCode,
} from "#lib/account/client.ts";
import { mountTurnstile } from "#lib/account/turnstile.ts";
import { m } from "#lib/paraglide/messages.js";
import { visitContext } from "#lib/visit.ts";

// Sign-in by emailed code, shared by checkout and the account page (ticket 47). Step one
// sends the code once Cloudflare's challenge has passed; step two signs this browser in.
let {
	onSignedIn,
	askAdult = true,
}: { onSignedIn: () => void; askAdult?: boolean } = $props();
const uid = $props.id();

let step = $state<"email" | "code" | "adult">("email");
let email = $state("");
let adult = $state(false);
let code = $state("");
let busy = $state(false);
let token = $state<string | null>(null);
let challengeLost = $state(false);
let problem = $state<string | null>(null);
let challengeBox = $state<HTMLElement>();
let root = $state<HTMLElement>();
let emailInput = $state<HTMLInputElement>();
let codeInput = $state<HTMLInputElement>();
let adultInput = $state<HTMLInputElement>();
let challenge: { reset: () => void; remove: () => void } | undefined;

onMount(() => {
	let gone = false;
	if (challengeBox)
		mountTurnstile(challengeBox, (next) => {
			token = next;
		})
			.then((mounted) => {
				if (gone) mounted.remove();
				else challenge = mounted;
			})
			.catch(() => {
				challengeLost = true;
			});
	return () => {
		gone = true;
		challenge?.remove();
	};
});

const SEND_PROBLEMS: Record<Exclude<SendCodeResult, "sent">, () => string> = {
	rate_limited: m.account_sign_in_rate_limited,
	mail_failed: m.account_sign_in_mail_failed,
	challenge_failed: m.account_sign_in_challenge_failed,
	invalid: m.account_sign_in_invalid_email,
	failed: m.account_sign_in_failed,
};

const VERIFY_PROBLEMS: Record<
	Exclude<VerifyResult, "signed_in">,
	() => string
> = {
	wrong_code: m.account_sign_in_wrong_code,
	adult_required: () =>
		askAdult
			? m.account_sign_in_adult_required()
			: m.account_delete_not_found(),
	rate_limited: m.account_sign_in_rate_limited,
	invalid: m.account_sign_in_invalid_code,
	failed: m.account_sign_in_failed,
};

/** Focus is still the form's (or nobody's): moving it on takes it from no one. */
function focusIsHere(): boolean {
	const active = document.activeElement;
	return (
		active === null || active === document.body || !!root?.contains(active)
	);
}

async function send(event: SubmitEvent) {
	event.preventDefault();
	if (busy || !token) return;
	busy = true;
	problem = null;
	const result = await sendCode(email.trim(), token, fetch);
	// A token works once, sent or not.
	challenge?.reset();
	busy = false;
	if (result === "sent") {
		const here = focusIsHere();
		code = "";
		adult = false;
		step = "code";
		await tick();
		if (here) codeInput?.focus();
	} else problem = SEND_PROBLEMS[result]();
}

function finishSignIn() {
	// Another Account may have synced on this device: Sync reads the gate again.
	void import("#lib/sync/instance.ts").then(({ restartSync }) => restartSync());
	onSignedIn();
}

async function verify(event: SubmitEvent) {
	event.preventDefault();
	if (busy) return;
	busy = true;
	problem = null;
	const result = await verifyCode(
		email.trim(),
		code.trim(),
		visitContext().surface,
		fetch,
	);
	busy = false;
	if (result === "signed_in") {
		finishSignIn();
	} else if (result === "adult_required" && askAdult) {
		const here = focusIsHere();
		adult = false;
		step = "adult";
		await tick();
		if (here) adultInput?.focus();
	} else problem = VERIFY_PROBLEMS[result]();
}

async function makeAccount(event: SubmitEvent) {
	event.preventDefault();
	if (busy || !adult) return;
	busy = true;
	problem = null;
	const result = await verifyCode(
		email.trim(),
		code.trim(),
		visitContext().surface,
		fetch,
		true,
	);
	busy = false;
	if (result === "signed_in") {
		finishSignIn();
	} else problem = VERIFY_PROBLEMS[result]();
}

async function startOver() {
	step = "email";
	code = "";
	adult = false;
	problem = null;
	await tick();
	emailInput?.focus();
}
</script>

<div class="sign-in" bind:this={root}>
	<form
		aria-label={m.account_sign_in_send()}
		onsubmit={send}
		hidden={step !== "email"}
	>
		<div class="field">
			<label class="label" for="{uid}-email">{m.account_sign_in_email()}</label>
			<input
				id="{uid}-email"
				class="input"
				type="email"
				autocomplete="email"
				required
				bind:this={emailInput}
				bind:value={email}
			/>
		</div>
		<div class="field">
			<p class="caption muted">{m.account_sign_in_challenge()}</p>
			<div class="challenge" bind:this={challengeBox}></div>
			{#if challengeLost}
				<p class="label" role="alert">{m.account_sign_in_challenge_unavailable()}</p>
			{:else if !token}
				<p class="caption muted">{m.account_sign_in_challenge_wait()}</p>
			{/if}
		</div>
		<!-- Disabled until the challenge passes: a code is sent only with its token. -->
		<button class="button-primary action" type="submit" disabled={busy || !token}>
			{busy ? m.account_sign_in_sending() : m.account_sign_in_send()}
		</button>
	</form>

	<!-- Always here, so each step's line is said when it appears. -->
	<div role="status" class:quiet={step === "email"}>
		{#if step === "code"}
			<p id="{uid}-sent">{m.account_sign_in_sent({ email: email.trim() })}</p>
		{:else if step === "adult"}
			<p id="{uid}-new-account">{m.account_sign_in_new_account({ email: email.trim() })}</p>
		{/if}
	</div>

	{#if step === "code"}
		<form aria-label={m.account_sign_in_verify()} onsubmit={verify}>
			<div class="field">
				<label class="label" for="{uid}-code">{m.account_sign_in_code()}</label>
				<input
					id="{uid}-code"
					class="input code numeral"
					type="text"
					inputmode="numeric"
					autocomplete="one-time-code"
					pattern={"[0-9]{6}"}
					maxlength="6"
					required
					aria-describedby="{uid}-sent"
					bind:this={codeInput}
					bind:value={code}
				/>
			</div>
			<button class="button-primary action" type="submit" disabled={busy}>
				{busy ? m.account_sign_in_verifying() : m.account_sign_in_verify()}
			</button>
			<button class="underline other" type="button" onclick={startOver}>
				{m.account_sign_in_other()}
			</button>
		</form>
	{:else if step === "adult"}
		<form aria-label={m.account_sign_in_make_account()} onsubmit={makeAccount}>
			<label class="check" for="{uid}-adult">
				<input
					id="{uid}-adult"
					type="checkbox"
					required
					aria-describedby="{uid}-new-account"
					bind:this={adultInput}
					bind:checked={adult}
				/>
				<span>{m.account_checkout_adult()}</span>
			</label>
			<button class="button-primary action" type="submit" disabled={busy || !adult}>
				{busy ? m.account_sign_in_making_account() : m.account_sign_in_make_account()}
			</button>
			<button class="underline other" type="button" onclick={startOver}>
				{m.account_sign_in_other()}
			</button>
		</form>
	{/if}

	<div aria-live="assertive">
		{#if problem}
			<p class="label" role="alert">{problem}</p>
		{/if}
	</div>
</div>

<style>
	.sign-in {
		/* The address in the confirmation can be longer than a line. */
		overflow-wrap: anywhere;
	}
	.sign-in,
	form {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--spacing-s-3);
		/* Not in `ch`: the form is as wide in every Theme's face. */
		max-width: 28rem;
	}
	form[hidden] {
		display: none;
	}
	/* Empty, it takes no room: the gap it would add is taken back. */
	.quiet {
		margin-block-end: calc(-1 * var(--spacing-s-3));
	}
	.field {
		display: grid;
		gap: 4px;
	}
	.check {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-height: 44px;
		cursor: pointer;
	}
	.check input {
		width: 24px;
		height: 24px;
		margin: 0;
	}
	.input {
		min-width: 0;
		width: 100%;
		min-height: 52px;
		padding: var(--spacing-s-1) var(--spacing-s-2);
		background: var(--color-paper);
		color: var(--color-ink);
		border: 2px solid var(--color-ink);
		border-radius: 0;
		font: inherit;
	}
	.code {
		max-width: 12rem;
		font-size: 1.5rem;
		letter-spacing: 0.2em;
	}
	/* Turnstile's widget is 65px tall; holding the space stops the button jumping down. */
	.challenge {
		min-height: 65px;
	}
	.muted {
		color: var(--color-ink-2);
	}
	.action {
		min-height: 52px;
		justify-self: start;
		cursor: pointer;
	}
	.action:disabled {
		background: var(--color-paper-2);
		color: var(--color-ink-3);
		cursor: default;
	}
	.other {
		justify-self: start;
		min-height: 44px;
		background: none;
		border: 0;
		padding: 0;
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
</style>
