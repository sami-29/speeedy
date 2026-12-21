<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import type { ActivityDay, ActivityWeek } from "./calendar.ts";

let { weeks }: { weeks: ActivityWeek[] } = $props();

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** The local calendar day as a readable date, without shifting the day in UTC. */
function dayLabel(date: string): string {
	const [year, month, day] = date.split("-").map(Number) as [
		number,
		number,
		number,
	];
	return dates.format(new Date(year, month - 1, day));
}

const label = (day: ActivityDay) =>
	m.stats_calendar_day({
		date: dayLabel(day.date),
		minutes: day.minutes,
		words: day.words,
	});
</script>

<div
	class="calendar"
	data-testid="activity-calendar"
	role="group"
	aria-label={m.stats_calendar_label()}
>
	{#each weeks as week, weekIndex (weekIndex)}
		{#each week as day (day.date)}
			<!-- A labelled picture of the day, not a control: 52 weeks of cells cannot each be a
			     24px touch target on a phone, and a cell does nothing when pressed. -->
			<span
				role="img"
				class="cell level-{day.level}"
				class:goal={day.goalMet}
				class:future={day.future}
				data-testid="calendar-day"
				data-date={day.date}
				data-level={day.level}
				data-goal={day.goalMet ? "true" : "false"}
				aria-label={day.future ? undefined : label(day)}
				aria-hidden={day.future ? "true" : undefined}
			>
				<span class="tip" aria-hidden="true">{label(day)}</span>
			</span>
		{/each}
	{/each}
</div>

<style>
	.calendar {
		display: grid;
		grid-auto-flow: column;
		grid-template-rows: repeat(7, auto);
		grid-template-columns: repeat(52, minmax(0, 1fr));
		gap: clamp(1px, 0.25vw, 3px);
		width: 100%;
	}

	.cell {
		position: relative;
		aspect-ratio: 1;
		width: 100%;
		min-width: 0;
		border-radius: min(var(--radius-control), 2px);
		background: color-mix(in srgb, var(--color-ink) 7%, var(--color-paper));
		display: block;
	}

	.cell.level-1 {
		background: color-mix(in srgb, var(--color-ink) 20%, var(--color-paper));
	}

	.cell.level-2 {
		background: color-mix(in srgb, var(--color-ink) 40%, var(--color-paper));
	}

	.cell.level-3 {
		background: color-mix(in srgb, var(--color-ink) 65%, var(--color-paper));
	}

	.cell.level-4 {
		background: color-mix(in srgb, var(--color-ink) 88%, var(--color-paper));
	}

	/* Goal met is a separate accent overlay, so the ink step for reading time still shows. */
	.cell.goal::after {
		content: "";
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 2px var(--color-accent);
		pointer-events: none;
	}

	.cell.future {
		visibility: hidden;
	}

	.tip {
		display: none;
		position: absolute;
		bottom: calc(100% + 6px);
		left: 50%;
		transform: translateX(-50%);
		z-index: 4;
		padding: 4px 8px;
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		background: var(--color-paper);
		color: var(--color-ink);
		font-size: 0.8125rem;
		font-weight: 600;
		line-height: 1.4;
		white-space: nowrap;
		pointer-events: none;
	}

	/* Keep the tooltip inside the page column at the edges of the grid. */
	.cell:nth-child(-n + 42) .tip {
		left: 0;
		transform: none;
	}

	.cell:nth-last-child(-n + 42) .tip {
		right: 0;
		left: auto;
		transform: none;
	}

	.cell:hover .tip {
		display: block;
	}
</style>
