<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { formatTimeLeft, minutesLeft } from "./timer.ts";

/** Reading time left before the next break. */
let { remainingMs }: { remainingMs: number } = $props();
</script>

<!-- Both wordings are in the page; the stylesheet shows one. A timer is not announced. -->
<p class="timer caption px-gutter text-ink-3" role="timer" data-testid="pomodoro-timer">
	<span class="exact">{m.pomodoro_break_in({ time: formatTimeLeft(remainingMs) })}</span>
	<span class="quiet">{m.pomodoro_break_in_minutes({ minutes: minutesLeft(remainingMs) })}</span>
</p>

<style>
	.timer {
		margin: 0;
		padding-top: var(--spacing-s-1);
		text-align: right;
		font-feature-settings: "tnum";
	}

	.quiet {
		display: none;
	}

	/* In the focus state it sits in the top margin, out of the reading's way, and says whole
	   minutes: nothing there changes more than once a minute. */
	:global(:root[data-focus="on"]) .timer {
		position: fixed;
		top: var(--spacing-s-1);
		right: var(--spacing-gutter);
		padding: 0;
		pointer-events: none;
	}

	:global(:root[data-focus="on"]) .exact {
		display: none;
	}

	:global(:root[data-focus="on"]) .quiet {
		display: inline;
	}
</style>
