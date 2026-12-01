<script lang="ts">
import { onMount } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { formatTimeLeft, type PomodoroState } from "./timer.ts";

let {
	timer,
	rounds,
	onresume,
	onextend,
	onclose,
}: {
	/** The break under way. */
	timer: PomodoroState;
	/** Focus rounds from one long break to the next. */
	rounds: number;
	/** The reader goes back to reading. */
	onresume: () => void;
	onextend: () => void;
	/** The screen was dismissed (Escape): the break ends and reading stays paused. */
	onclose: () => void;
} = $props();

let dialog: HTMLDialogElement | undefined = $state();
let heading: HTMLElement | undefined = $state();

const over = $derived(timer.remainingMs === 0);
const title = $derived(
	over
		? m.pomodoro_over_title()
		: timer.phase === "long-break"
			? m.pomodoro_long_break_title()
			: m.pomodoro_break_title(),
);
const round = $derived(timer.rounds % rounds || rounds);

onMount(() => {
	dialog?.showModal();
	// The heading, not a button: a Space meant for the reader must not skip the break.
	heading?.focus();
});
</script>

<dialog
	class="break bg-paper text-ink"
	aria-labelledby="break-title"
	data-testid="pomodoro-break"
	bind:this={dialog}
	{onclose}
>
	<div class="poster poster-axis sheet">
		<h2 id="break-title" class="headline poster-head heading" tabindex="-1" bind:this={heading}>
			{title}
		</h2>
		<div class="body">
			<p class="numeral left" role="timer" data-testid="pomodoro-break-left">
				{formatTimeLeft(timer.remainingMs)}
			</p>
			<p class="lead">{over ? m.pomodoro_over_note() : m.pomodoro_break_note()}</p>
			<p class="label text-ink-2">{m.pomodoro_round({ round, rounds })}</p>
			<div class="actions">
				<!-- One button that changes, so keyboard focus stays on it when the break runs out. -->
				<button
					type="button"
					class={over ? "button-primary" : "segment border-2 border-ink"}
					onclick={onresume}>{over ? m.pomodoro_resume() : m.pomodoro_skip()}</button
				>
				<button type="button" class="segment border-2 border-ink" onclick={onextend}
					>{m.pomodoro_extend()}</button
				>
			</div>
			<p role="status" class="sr-only">{over ? title : ""}</p>
		</div>
	</div>
</dialog>

<style>
	/* A whole screen of paper over the reader: nothing moves and nothing counts but the break. */
	.break {
		position: fixed;
		inset: 0;
		width: 100%;
		height: 100%;
		max-width: 100%;
		max-height: 100%;
		margin: 0;
		padding: 0;
		border: 0;
		overflow-y: auto;
	}

	.sheet {
		align-content: center;
		min-height: 100%;
		padding-block: var(--spacing-s-4);
	}

	/* Focused for screen readers when the break opens; it is not a control. */
	.heading {
		margin: 0;
		outline: none;
	}

	.body {
		display: grid;
		gap: var(--spacing-s-2);
		justify-items: start;
	}

	.body p {
		margin: 0;
	}

	.lead {
		max-width: 30ch;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-2);
		padding-top: var(--spacing-s-2);
	}
</style>
