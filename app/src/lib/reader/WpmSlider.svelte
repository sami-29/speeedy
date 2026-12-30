<script lang="ts">
import Icon from "#lib/Icon.svelte";
import { m } from "#lib/paraglide/messages.js";
import { zoneName } from "./copy.ts";
import {
	stepWpm,
	WPM_MAX,
	WPM_MIN,
	WPM_STEP,
	wpmForKey,
	wpmFromDrag,
} from "./wpm.ts";
import { zoneFor } from "./zones.ts";

let { wpm, onchange }: { wpm: number; onchange: (wpm: number) => void } =
	$props();

// Where a drag began. Plain variables: the drag itself changes `wpm`, not these.
let dragX = 0;
let dragWpm = 0;
let dragging = $state(false);

const valueText = $derived(
	m.reader_speed_text({ wpm, zone: zoneName(zoneFor(wpm).id) }),
);

function onKeydown(event: KeyboardEvent) {
	const next = wpmForKey(event, wpm);
	if (next === undefined) return;
	event.preventDefault();
	if (next !== wpm) onchange(next);
}

function onPointerDown(event: PointerEvent) {
	if (event.button !== 0) return;
	dragX = event.clientX;
	dragWpm = wpm;
	dragging = true;
	(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function onPointerMove(event: PointerEvent) {
	if (!dragging) return;
	const next = wpmFromDrag(dragWpm, event.clientX - dragX);
	if (next !== wpm) onchange(next);
}

function endDrag(event: PointerEvent) {
	dragging = false;
	const target = event.currentTarget as HTMLElement;
	if (target.hasPointerCapture(event.pointerId)) {
		target.releasePointerCapture(event.pointerId);
	}
}
</script>

<div class="wpm">
	<button
		type="button"
		class="stepper"
		aria-label={m.reader_slower()}
		disabled={wpm <= WPM_MIN}
		onclick={() => onchange(stepWpm(wpm, -WPM_STEP))}><Icon name="minus" size={16} /></button
	>
	<div class="readout" data-testid="wpm">
		<span
			class="value"
			class:dragging
			role="slider"
			tabindex="0"
			aria-label={m.reader_speed_label()}
			aria-valuemin={WPM_MIN}
			aria-valuemax={WPM_MAX}
			aria-valuenow={wpm}
			aria-valuetext={valueText}
			onkeydown={onKeydown}
			onpointerdown={onPointerDown}
			onpointermove={onPointerMove}
			onpointerup={endDrag}
			onpointercancel={endDrag}>{wpm} <span class="unit">{m.reader_wpm_unit()}</span></span
		>
	</div>
	<button
		type="button"
		class="stepper"
		aria-label={m.reader_faster()}
		disabled={wpm >= WPM_MAX}
		onclick={() => onchange(stepWpm(wpm, WPM_STEP))}><Icon name="plus" size={16} /></button
	>
</div>

<style>
	/* The speed in the bottom bar, between its two steps, at the size of the controls. */
	.wpm {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-width: 0;
	}

	.readout {
		display: flex;
		min-width: 5.5rem;
		justify-content: center;
		font-weight: 600;
		white-space: nowrap;
	}

	/* The number is the control: drag it sideways, or use the arrow keys. Vertical panning
	   stays with the page so a touch can still scroll. */
	.value {
		font-size: 1.125rem;
		font-feature-settings: "tnum";
		cursor: ew-resize;
		touch-action: pan-y;
		user-select: none;
		-webkit-user-select: none;
	}

	.value.dragging {
		cursor: grabbing;
	}

	.unit {
		font-size: var(--type-caption);
		line-height: normal;
		color: var(--color-ink-2);
	}

	@container reader (width < 861px) {
		.stepper {
			width: 44px;
			height: 44px;
		}

		.value {
			min-width: 44px;
			line-height: 44px;
			text-align: center;
		}
	}

	/* The largest phones on their side are past 861px. */
	@media (640px <= width < 1000px) and (max-height: 480px) {
		.stepper {
			width: 44px;
			height: 44px;
		}

		.value {
			min-width: 44px;
			line-height: 44px;
			text-align: center;
		}
	}

	@media (max-width: 399px), (640px <= width < 1000px) and (max-height: 480px) {
		.wpm {
			gap: 4px;
		}

		.readout {
			min-width: 4.25rem;
		}
	}
</style>
