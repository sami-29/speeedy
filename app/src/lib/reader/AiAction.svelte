<script lang="ts" generics="T extends { usage: AiUsage }">
import { type AiKind, type AiUsage, readFeature } from "@speeedy/contracts";
import { onDestroy, onMount } from "svelte";
import { onSignedInChange } from "#lib/account/signed-in.ts";
import { plusFigures } from "#lib/legal/figures.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { visitContext } from "#lib/visit.ts";
import {
	type Allowance,
	type Failure,
	grantAiPermission,
	type Outcome,
	readAiUsage,
	resetDate,
	resetTime,
	usageBlocks,
} from "../ai/client.ts";
import { type Line, type LineId, lineFor } from "../ai/error-lines.ts";
import { onAiPermissionChange } from "../ai/prefs.ts";
import AiUsageLine from "./AiUsageLine.svelte";
import { holdsFocus as keyboardIn, moveFocus } from "./hand-focus.ts";

let {
	kind,
	request,
	onmade,
	making = $bindable(false),
}: {
	kind: AiKind;
	request: (signal: AbortSignal) => Promise<Outcome<T>>;
	onmade: (value: T, held: boolean, signal: AbortSignal) => void;
	making?: boolean;
} = $props();
const quiz = $derived(kind === "quiz");
/** The refusal each reason the counter blocks an AI action is worded as. */
const STOPPED_BY = {
	off: "ai_unavailable",
	paused: "ai_budget_paused",
	limit: "ai_limit_reached",
	no_plan: "plus_required",
} as const satisfies Record<Exclude<Allowance, "open">, Failure>;

type Stage = "plan" | "teaser" | "stopped" | "ready" | "making";
let stage = $state<Stage>("plan");
let usage = $state.raw<AiUsage>();
/** The one line shown when something stops an AI action, and what its Try again does. */
let stopped = $state.raw<{ line: Line; again: "begin" | "make" }>();
let declined = $state(false);
let cancelled = $state(false);
let withdrawnNote = $state(false);
let adultTick = $state(false);
let granting = $state(false);
let grantProblem = $state("");

/** The count before the quiz was asked for: what a cancelled request goes back to. */
let beforeMake: AiUsage | undefined;

let root = $state<HTMLElement>();
let cancelButton = $state<HTMLButtonElement>();
let makeButton = $state<HTMLButtonElement>();
let noticeHeading = $state<HTMLHeadingElement>();
let retryButton = $state<HTMLButtonElement>();
let stoppedLine = $state<HTMLParagraphElement>();

// A request is only listened to while its number is the latest: cancelling, closing the panel
// and asking again each move it on, so a late answer is dropped and never shown.
let attempt = 0;
let controller: AbortController | undefined;
const surface = visitContext().surface;
const figures = plusFigures();

const needsAdult = $derived(usage !== undefined && !usage.adult);
const permitted = $derived(Boolean(usage?.adult && usage.permission));
const asked = $derived(!permitted && !declined);

/** How long after Cancel the counter is read again: the Worker gives the action back by then. */
const RECOUNT_MS = 1_000;
const RECOUNTS = 5;

/** Whether the keyboard is in this view: only then does a replaced button hand its focus on. */
const holdsFocus = () => keyboardIn(root);

/** Show the line that stopped the action. A keyboard in the view goes to Try again, or the line. */
async function stop(failure: Failure, again: "begin" | "make", held: boolean) {
	stopped = { line: lineFor(failure), again };
	stage = "stopped";
	await moveFocus(held, () => retryButton ?? stoppedLine);
}

async function begin(held = holdsFocus()) {
	const mine = ++attempt;
	controller?.abort();
	controller = new AbortController();
	const { signal } = controller;
	stopped = undefined;
	grantProblem = "";
	adultTick = false;
	withdrawnNote = false;
	making = false;
	stage = "plan";
	// Catch me up stays Plus only: check its feature first so free and signed-out readers see
	// the Plus teaser without asking for usage. Quiz me works on free Accounts, so check usage
	// directly and show the signed-out view on 401.
	if (!quiz) {
		const allowed = await readFeature(fetch, "aiCatchUp");
		if (mine !== attempt) return;
		if (allowed === null) return stop("offline", "begin", held);
		if (allowed === false) {
			stage = "teaser";
			return;
		}
	}
	const read = await readAiUsage(fetch, signal, kind);
	if (mine !== attempt) return;
	if (!read.ok) {
		if (read.error === "cancelled") return;
		if (quiz && read.error === "signed_out") {
			stage = "teaser";
			return;
		}
		await stop(read.error, "begin", held);
		return;
	}
	usage = read.value;
	const blocked = usageBlocks(read.value);
	if (blocked === "open") {
		stage = "ready";
		await moveFocus(held, () => (asked ? noticeHeading : makeButton));
		return;
	}
	await stop(STOPPED_BY[blocked], "begin", held);
}

async function refreshUsage() {
	const mine = attempt;
	const read = await readAiUsage(fetch, undefined, kind);
	if (mine === attempt && read.ok) usage = read.value;
}

/**
 * After Cancel the Worker gives the action back, but a little later than the cancel: a count
 * read at once is one too high. The count from before stays on screen, and the real one
 * replaces it once it has come back down, or after a few tries, when something else (another
 * tab) has used an action.
 */
async function recount(before: AiUsage | undefined, mine: number) {
	for (let tries = 1; tries <= RECOUNTS; tries++) {
		await new Promise((resolve) => setTimeout(resolve, RECOUNT_MS));
		if (mine !== attempt) return;
		const read = await readAiUsage(fetch, undefined, kind);
		if (mine !== attempt) return;
		if (!read.ok) continue;
		if (!before || read.value.used <= before.used || tries === RECOUNTS) {
			usage = read.value;
			return;
		}
	}
}

async function make(held = holdsFocus()) {
	const mine = ++attempt;
	controller?.abort();
	controller = new AbortController();
	cancelled = false;
	withdrawnNote = false;
	grantProblem = "";
	stopped = undefined;
	beforeMake = usage;
	stage = "making";
	making = true;
	await moveFocus(held, () => cancelButton);
	if (mine !== attempt) return;
	const result = await request(controller.signal);
	if (mine !== attempt) return;
	if (!result.ok) {
		making = false;
		if (result.error === "cancelled") return;
		// Cancel is still on screen: the keyboard on it goes to the line that replaces it.
		const heldNow = holdsFocus();
		if (
			result.error === "ai_consent_required" ||
			result.error === "adult_required"
		) {
			const fresh = await readAiUsage(fetch, undefined, kind);
			if (mine !== attempt) return;
			if (!fresh.ok && fresh.error === "signed_out") {
				if (quiz) stage = "teaser";
				else await stop("signed_out", "begin", heldNow);
				return;
			}
			if (fresh.ok) {
				usage = fresh.value;
			} else if (usage) {
				usage = {
					...usage,
					...(result.error === "adult_required"
						? { adult: false }
						: { permission: false }),
				};
			}
			declined = false;
			adultTick = false;
			withdrawnNote = result.error === "ai_consent_required";
			stage = "ready";
			await moveFocus(heldNow, () => noticeHeading);
			return;
		}
		if (
			result.error === "ai_limit_reached" ||
			result.error === "ai_failure_limit"
		)
			await refreshUsage();
		if (mine !== attempt) return;
		return stop(result.error, "make", heldNow);
	}

	onmade(result.value, holdsFocus(), controller.signal);
}
async function cancel() {
	const mine = ++attempt;
	controller?.abort();
	cancelled = true;
	making = false;
	// The request is given back by the Worker: show the count from before it was asked for.
	usage = beforeMake;
	stage = "ready";
	await moveFocus(true, () => makeButton);
	void recount(beforeMake, mine);
}

async function allow() {
	if (granting || !usage || (needsAdult && !adultTick)) return;
	const mine = attempt;
	const held = holdsFocus();
	granting = true;
	grantProblem = "";
	const res = await grantAiPermission(
		kind,
		{
			accountId: usage.accountId,
			revision: usage.permissionRevision,
			...(needsAdult ? { adult: true } : {}),
		},
		fetch,
	);
	granting = false;
	if (mine !== attempt) return;
	if (!res.ok) {
		if (res.error === "signed_out") {
			if (quiz) stage = "teaser";
			else await stop("signed_out", "begin", held);
			return;
		}
		if (res.error === "ai_permission_stale") {
			const reloading = begin(held);
			const after = attempt;
			await reloading;
			if (after === attempt && stage === "ready" && asked)
				grantProblem = TEXTS.permission_stale();
			return;
		}
		grantProblem = TEXTS[lineFor(res.error).id]();
		return;
	}
	usage = {
		...usage,
		adult: true,
		permission: true,
		permissionRevision: res.value,
	};
	adultTick = false;
	withdrawnNote = false;
	void make(held);
}

async function decline() {
	declined = true;
	grantProblem = "";
	await moveFocus(true, () => makeButton);
}

async function start() {
	if (permitted) return make();
	declined = false;
	grantProblem = "";
	await moveFocus(true, () => noticeHeading);
}

onMount(() => {
	void begin();
	const stopSignIn = onSignedInChange(() => {
		void begin();
	});
	const stopPerm = onAiPermissionChange(() => {
		if (granting) return;
		if (stage === "ready" || stage === "stopped") void begin();
	});
	return () => {
		stopSignIn();
		stopPerm();
	};
});
onDestroy(() => {
	attempt++;
	controller?.abort();
});
const daily = $derived(usage?.period === "day");
const date = $derived(usage ? resetDate(usage.resetsAt) : undefined);
const time = $derived(usage ? resetTime(usage.resetsAt) : undefined);
const TEXTS: Record<LineId, () => string> = {
	offline: () =>
		m.quiz_line_offline({ item: quiz ? m.quiz_item() : m.catch_up_item() }),
	signed_out: () =>
		m.quiz_line_signed_out({
			feature: quiz ? m.check_quiz_name() : m.catch_up_name(),
		}),
	plus_required: () =>
		m.quiz_line_plus_required({
			feature: quiz ? m.check_quiz_name() : m.catch_up_name(),
		}),
	adult_required: m.quiz_line_adult_required,
	consent_required: m.quiz_line_consent_required,
	permission_stale: m.quiz_line_permission_stale,
	unavailable: () =>
		m.quiz_line_unavailable({
			feature: quiz ? m.check_quiz_name() : m.catch_up_name(),
		}),
	request_refused: m.quiz_line_request_refused,
	too_long: () => (quiz ? m.quiz_line_too_long() : m.catch_up_line_too_long()),
	language: () =>
		m.quiz_line_language({
			feature: quiz ? m.check_quiz_name() : m.catch_up_name(),
		}),
	limit: () => {
		const cap = usage?.limit ?? 0;
		if (daily) {
			return time
				? m.quiz_line_limit_day({ limit: cap, time })
				: m.quiz_line_limit_day_undated({ limit: cap });
		}
		return date
			? (quiz ? m.quiz_line_limit : m.catch_up_line_limit)({
					limit: cap,
					date,
				})
			: (quiz ? m.quiz_line_limit_undated : m.catch_up_line_limit_undated)({
					limit: cap,
				});
	},
	failure_limit: () => {
		if (daily && time) return m.quiz_line_failure_limit_day({ time });
		if (!daily && date) return m.quiz_line_failure_limit_month({ date });
		return m.quiz_line_failure_limit();
	},
	in_flight: () =>
		m.quiz_line_in_flight({ item: quiz ? m.quiz_item() : m.catch_up_item() }),
	rate_limited: () =>
		m.quiz_line_rate_limited({
			items: quiz ? m.quiz_items() : m.catch_up_items(),
		}),
	paused: () =>
		daily
			? m.quiz_line_paused_free()
			: m.quiz_line_paused({
					feature: quiz ? m.check_quiz_name() : m.catch_up_name(),
				}),
	failed: () =>
		m.quiz_line_failed({ item: quiz ? m.quiz_item() : m.catch_up_item() }),
	timeout: m.quiz_line_timeout,
	unknown: m.quiz_line_unknown,
};
</script>

<div class="action" bind:this={root}>
	{#if stage === "plan"}
		<p role="status" class="label text-ink-2" data-testid="{kind}-checking">{m.quiz_checking()}</p>
	{:else if stage === "teaser"}
		{#if quiz}
			<div class="free" data-testid="quiz-signed-out">
				<p class="lead">{m.quiz_lead()}</p>
				<p class="label">{m.quiz_signed_out_account({ freeQuizzes: figures.freeQuizzes })}</p>
				<p class="caption text-ink-2">{m.quiz_free_ways()}</p>
				<a class="text-button" href={localizeHref("/account/sign-in")}>{m.account_sign_in_name()}</a>
			</div>
		{:else}
			<div class="free" data-testid="{kind}-free">
				<p class="tag caption">{m.quiz_plus_tag()}</p>
				<p class="lead">{m.catch_up_lead()}</p>
				{#if surface === "twa"}
					<p class="label">{m.plus_web_only()}</p>
				{:else}
					<a class="text-button" href={localizeHref("/plus")}>{m.support_plus_link()}</a>
				{/if}
			</div>
		{/if}
	{:else if stage === "stopped" && stopped}
		<div class="stopped" data-testid="{kind}-stopped">
			<p role="status" class="lead" tabindex="-1" bind:this={stoppedLine}>{TEXTS[stopped.line.id]()}</p>
			{#if stopped.line.link === "account"}
				<a class="text-button" href={localizeHref("/account")}>{m.quiz_account_link()}</a>
			{:else if stopped.line.id === "limit" && daily}
				{#if surface === "twa"}
					<p class="label">{m.plus_web_only()}</p>
				{:else}
					<a class="text-button" href={localizeHref("/plus")}>{m.support_plus_link()}</a>
				{/if}
			{/if}
			<AiUsageLine {kind} {usage} dated={false}/>
			{#if stopped.line.retry}
				<div class="actions">
					<button type="button" class="segment border-2 border-ink" bind:this={retryButton} onclick={() => (stopped?.again === "make" ? make() : begin())}>{m.theme_retry()}</button>
				</div>
			{/if}
		</div>
	{:else if stage === "ready"}
		<p class="lead">{quiz ? m.quiz_lead() : m.catch_up_lead()}</p>
		{#if asked}
			<section class="notice" aria-labelledby="{kind}-notice-title" data-testid="{kind}-notice">
				<h4 id="{kind}-notice-title" class="title" tabindex="-1" bind:this={noticeHeading}>{m.quiz_notice_title()}</h4>
				<p class="label">{quiz ? m.quiz_notice_what() : m.catch_up_notice_what()}</p>
				<p class="caption text-ink-2">{m.quiz_notice_rights()}</p>
				<p class="caption"><a class="text-button" href={localizeHref("/privacy#ai")}>{m.quiz_notice_privacy()}</a></p>
				{#if needsAdult}
					<label class="check" for="{kind}-adult">
						<input id="{kind}-adult" type="checkbox" required bind:checked={adultTick} />
						<span>{m.account_checkout_adult()}</span>
					</label>
				{/if}
				{#if grantProblem}
					<p role="alert" class="caption text-red-ink">{grantProblem}</p>
				{/if}
				<div class="actions">
					<button
						type="button"
						class="button-primary"
						disabled={granting || (needsAdult && !adultTick)}
						onclick={allow}>{quiz ? m.quiz_notice_allow() : m.catch_up_notice_allow()}</button
					>
					<button type="button" class="segment border-2 border-ink" disabled={granting} onclick={decline}>{m.quiz_notice_decline()}</button>
				</div>
			</section>
		{:else}
			<div class="actions">
				<button type="button" class="button-primary" bind:this={makeButton} onclick={start}>{quiz ? m.quiz_make() : m.catch_up_make()}</button>
			</div>
		{/if}
		<AiUsageLine {kind} {usage}/>
		<p role="status" class="caption text-ink-2" data-testid="{kind}-note">
			{#if declined && !permitted}{quiz ? m.quiz_declined() : m.catch_up_declined()}{:else if withdrawnNote}{m.quiz_line_consent_required()}{:else if cancelled}{m.quiz_cancelled()}{/if}
		</p>
	{:else if stage === "making"}
		<p role="status" class="lead" data-testid="{kind}-making">{quiz ? m.quiz_making() : m.catch_up_making()}</p>
		<div class="actions">
			<button type="button" class="segment border-2 border-ink" bind:this={cancelButton} onclick={cancel}>{m.quiz_cancel()}</button>
		</div>
	{/if}
</div>

<style>
	.action,
	.free,
	.stopped,
	.notice {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		justify-items: start;
		gap: var(--spacing-s-2);
	}

	.action {
		justify-items: stretch;
		gap: var(--spacing-s-3);
	}

	.action p,
	.action h4 {
		margin: 0;
	}

	.action > p,
	.free > p,
	.stopped > p,
	.notice > p {
		max-width: 52ch;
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

	/* The Plus label: a small ruled word, ink on the ground, never a colour of its own. */
	.tag {
		padding: 0 var(--spacing-s-1);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		font-weight: 800;
	}

	.notice {
		padding-block: var(--spacing-s-2);
		border-block: 2px solid var(--color-ink);
	}

	h4:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-2);
	}

	[role="status"]:empty {
		display: none;
	}

	button:focus-visible,
	a:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
	}
</style>
