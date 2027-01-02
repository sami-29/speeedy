<script lang="ts">
import type { SessionRecord } from "@speeedy/engine";
import { onDestroy, type Snippet } from "svelte";
import { audio } from "#lib/audio/instance.ts";
import { UNLOCK_HERO_S } from "#lib/audio/sets.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import type { Described } from "#lib/profile/catalog.ts";
import Dial from "#lib/profile/Dial.svelte";
import SupportReminder from "#lib/SupportReminder.svelte";

let {
	record,
	unlocks,
	listen = false,
	onclose,
	check,
}: {
	/** The Session that reached the last word. */
	record: SessionRecord;
	/** What it newly earned, each unlocked here in turn. Empty with achievements hidden. */
	unlocks: readonly Described[];
	/** Whether the finished Session was a Listen Session. */
	listen?: boolean;
	onclose: () => void;
	/** The button to check what was read, under the numbers. Absent when none is offered. */
	check?: Snippet;
} = $props();

let closeButton = $state<HTMLButtonElement>();

/** Below this many words read, the speed is too rough to show. */
const WPM_MIN_WORDS = 20;
/** One unlock lasts about a second; the next starts once it has settled. */
const UNLOCK_GAP_MS = 1200;
/** The label follows the hero beat by 50 ms. */
const LABEL_MS = UNLOCK_HERO_S * 1000 + 50;

const words = $derived(
	record.wordsRead === 1
		? m.session_end_word()
		: m.session_end_words({ count: record.wordsRead.toLocaleString() }),
);
const time = $derived.by(() => {
	const seconds = Math.round(record.activeMs / 1000);
	return seconds >= 60
		? m.session_end_minutes({
				minutes: Math.floor(seconds / 60),
				seconds: seconds % 60,
			})
		: m.session_end_seconds({ seconds });
});

// The unlocks that have started: each one plays its motion and its chime once.
let started = $state(0);
// Not state: counting what is scheduled must not run the effect again.
let scheduled = 0;
const timers: ReturnType<typeof setTimeout>[] = [];

$effect(() => {
	for (; scheduled < unlocks.length; scheduled++) {
		const turn = scheduled;
		timers.push(
			setTimeout(() => {
				started = turn + 1;
				audio().unlockChime();
			}, turn * UNLOCK_GAP_MS),
		);
	}
});

onDestroy(() => {
	for (const timer of timers) clearTimeout(timer);
});
</script>

<section class="session-end" aria-labelledby="session-end-title" data-session-end>
	<div class="head">
		<h2 id="session-end-title">{m.session_end_title()}</h2>
		<button type="button" class="close" bind:this={closeButton} onclick={onclose}>{m.session_end_close()}</button>
	</div>
	<p class="numbers">
		{#if record.wpm > 0 && record.wordsRead >= WPM_MIN_WORDS}
			<span class="speed label" data-testid="session-wpm">
				<span class="numeral text-(length:--type-claim)">{record.wpm}</span> {m.reader_wpm_unit()}
			</span>
		{/if}
		<span class="details">
			<span data-testid="session-words">{words}</span>
			<span data-testid="session-time">{time}</span>
		</span>
	</p>
	{#if check}
		<div class="check">{@render check()}</div>
	{/if}
	<div role="status">
	{#if started > 0}
		<ul class="unlocks">
			{#each unlocks.slice(0, started) as item (item.id)}
				<li class="unlock">
					<Dial
						label={m.badge_earned({ name: item.name })}
						mark={item.mark}
						progress={1}
						earned
						size={72}
						play
					/>
					<div class="unlock-text" style:animation-delay="{LABEL_MS}ms">
						<p class="unlock-name"><span>{m.session_end_unlocked()}</span> {item.name}</p>
						<p class="rule">{item.rule}</p>
					</div>
				</li>
			{/each}
		</ul>
		<a class="profile" href={localizeHref("/account")}>{m.session_end_profile()}</a>
	{/if}
	</div>
	<SupportReminder {listen} ondismiss={() => closeButton?.focus()} />
</section>

<style>
	.session-end {
		position: absolute;
		inset-inline: var(--spacing-gutter);
		bottom: var(--spacing-s-2);
		z-index: 2;
		display: grid;
		gap: var(--spacing-s-2);
		width: auto;
		max-width: 34rem;
		max-height: calc(100% - var(--spacing-s-3));
		margin-inline: auto;
		padding: var(--spacing-s-3);
		overflow-y: auto;
		border: 2px solid var(--color-rule);
		border-radius: var(--radius-control);
		background: var(--color-paper);
		color: var(--color-ink);
		font-family: var(--font-sans);
		cursor: auto;
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-2);
	}

	h2,
	p {
		margin: 0;
	}

	h2 {
		font-size: 1.125rem;
		font-weight: 700;
		letter-spacing: -0.015em;
	}

	.close {
		min-height: 2.75rem;
		padding: 0 var(--spacing-s-2);
		border: 1px solid var(--color-ink-3);
		border-radius: var(--radius-control);
		background: transparent;
		color: var(--color-ink-2);
		font: 500 var(--type-label)/1 var(--font-sans);
		cursor: pointer;
	}

	.close:hover {
		color: var(--color-ink);
	}

	.numbers {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-1) var(--spacing-s-2);
		font-variant-numeric: tabular-nums;
	}

	.speed {
		white-space: nowrap;
	}

	.details {
		display: grid;
		color: var(--color-ink-2);
		font-size: var(--type-label);
		line-height: 1.35;
	}

	@media (width < 861px) {
		.session-end {
			padding: var(--spacing-s-1) var(--spacing-s-2);
			gap: var(--spacing-s-1);
		}
	}

	/* The Lesson strip leaves just enough room for the heading and numbers. */
	@media (max-height: 640px) {
		.session-end {
			bottom: 0;
			max-height: 100%;
			padding-top: 4px;
			gap: 4px;
		}
	}

	.check {
		justify-self: start;
	}

	[role="status"] {
		display: grid;
		gap: var(--spacing-s-2);
	}

	[role="status"]:empty {
		display: none;
	}

	.unlocks {
		display: grid;
		gap: var(--spacing-s-2);
		margin: 0;
		padding: var(--spacing-s-2) 0 0;
		border-top: 1px solid var(--color-rule);
		list-style: none;
	}

	.unlock {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-2);
	}

	.unlock-text {
		display: grid;
		gap: 0.25rem;
		min-width: 0;
	}

	.unlock-name {
		font-size: 1.125rem;
		font-weight: 700;
		letter-spacing: -0.015em;
	}

	.unlock-name span {
		color: var(--color-accent-ink);
	}

	.rule {
		color: var(--color-ink-2);
		font-size: 0.9375rem;
		line-height: 1.45;
	}

	/* Under reduced motion the label is simply there (app.css stops every animation). */
	.unlock-text {
		animation: label-in 360ms cubic-bezier(0.16, 1, 0.3, 1) backwards;
	}

	@keyframes label-in {
		from {
			opacity: 0;
			translate: -6px 0;
		}
	}

	.profile {
		justify-self: start;
		display: inline-flex;
		align-items: center;
		min-height: 2.75rem;
		color: var(--color-accent-ink);
		font-weight: 500;
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}

	:is(button, a):focus-visible {
		outline: 2px solid var(--color-accent-ink);
		outline-offset: 2px;
	}
</style>
