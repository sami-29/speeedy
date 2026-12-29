<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import type { VoiceHours } from "./voice-hours.ts";

let { hours }: { hours: VoiceHours } = $props();
</script>

<div class="hours">
	<span class="label">{m.listen_voice_hours()}</span>
	<div class="track" aria-hidden="true">
		<div class="fill" style:transform="scaleX({Math.min(hours.used / hours.limit, 1)})"></div>
	</div>
	<p class="caption text-ink-2">
		{m.listen_voice_usage({used:hours.used.toFixed(1),limit:hours.limit,date:hours.reset})}
		{#if hours.warn}{hours.left >= 0.5
				? m.listen_voice_warning({ left: hours.left })
				: m.listen_voice_warning_under_half()}{/if}
	</p>
</div>

<style>
	.hours {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: var(--spacing-s-1);
		width: 100%;
	}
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
	}
	p {
		grid-column: 1 / -1;
		margin: 0;
	}
</style>
