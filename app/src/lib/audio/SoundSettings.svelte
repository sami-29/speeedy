<script lang="ts">
import { onMount } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { BED_IDS, type BedId, RECORDED_BEDS, RECORDINGS } from "./beds.ts";
import { audio } from "./instance.ts";
import { type BusName, MAX_TICK_PITCH, MIN_TICK_PITCH } from "./prefs.ts";
import {
	SOUND_SET_IDS,
	type SoundSetId,
	UNLOCK_CHIME_IDS,
	type UnlockChimeId,
} from "./sets.ts";

let {
	silent,
}: {
	/** The open Reading Mode makes no sound of its own: it can tick, and has no voice to turn up. */
	silent: boolean;
} = $props();

const system = audio();
let prefs = $state(system.prefs);
onMount(() => {
	prefs = system.prefs;
	const unsubscribe = system.subscribe(() => {
		prefs = system.prefs;
	});
	return () => {
		unsubscribe();
		system.stopPreview();
	};
});

const VOLUME_STEP = 0.1;
const PITCH_STEP = 0.1;

const bedName = (bed: BedId) =>
	({
		white: m.sound_ambient_white,
		pink: m.sound_ambient_pink,
		brown: m.sound_ambient_brown,
		rain: m.sound_ambient_rain,
		cafe: m.sound_ambient_cafe,
		fire: m.sound_ambient_fire,
	})[bed]();

const setName = (set: SoundSetId) =>
	({
		speeedy: m.sound_set_speeedy,
		softpop: m.sound_set_softpop,
		woodblock: m.sound_set_woodblock,
		typewriter: m.sound_set_typewriter,
		glass: m.sound_set_glass,
	})[set]();

const setNote = (set: SoundSetId) =>
	({
		speeedy: m.sound_set_speeedy_note,
		softpop: m.sound_set_softpop_note,
		woodblock: m.sound_set_woodblock_note,
		typewriter: m.sound_set_typewriter_note,
		glass: m.sound_set_glass_note,
	})[set]();

const chimeName = (chime: UnlockChimeId) =>
	({
		fifth: m.sound_unlock_fifth,
		bell: m.sound_unlock_bell,
		three: m.sound_unlock_three,
		blips: m.sound_unlock_blips,
	})[chime]();

const chimeNote = (chime: UnlockChimeId) =>
	({
		fifth: m.sound_unlock_fifth_note,
		bell: m.sound_unlock_bell_note,
		three: m.sound_unlock_three_note,
		blips: m.sound_unlock_blips_note,
	})[chime]();

function nudge(bus: BusName, direction: 1 | -1) {
	system.setVolume(bus, prefs.volumes[bus] + direction * VOLUME_STEP);
}

const percent = (bus: BusName) =>
	m.sound_volume_value({ percent: Math.round(prefs.volumes[bus] * 100) });
</script>

{#snippet volume(bus: BusName, id: string, label: string, quieter: string, louder: string)}
	<div class="row">
		<span id="{id}-label" class="label">{label}</span>
		<span class="steps">
			<button
				type="button"
				class="stepper"
				aria-label={quieter}
				disabled={prefs.volumes[bus] <= 0}
				onclick={() => nudge(bus, -1)}>−</button
			>
			<output class="value" data-testid={id} aria-labelledby="{id}-label">{percent(bus)}</output>
			<button
				type="button"
				class="stepper"
				aria-label={louder}
				disabled={prefs.volumes[bus] >= 1}
				onclick={() => nudge(bus, 1)}>+</button
			>
		</span>
	</div>
{/snippet}

{#snippet toggle(id: string, label: string, note: string, on: boolean, set: (on: boolean) => void)}
	<div class="row">
		<label class="check label" for={id}>{label}</label>
		<input
			{id}
			type="checkbox"
			checked={on}
			aria-describedby="{id}-note"
			onchange={(event) => set(event.currentTarget.checked)}
		/>
		<p id="{id}-note" class="caption note text-ink-2">{note}</p>
	</div>
{/snippet}

<div role="group" aria-label={m.sound_label()} class="settings" data-testid="sound-settings">
	{@render toggle("sound-mute", m.sound_mute(), m.sound_mute_note(), prefs.muted, (on) =>
		system.setMuted(on),
	)}
	{@render toggle(
		"sound-interface",
		m.sound_interface(),
		m.sound_interface_note(),
		prefs.interfaceSounds,
		(on) => system.setInterfaceSounds(on),
	)}
	{#if silent}
		{@render toggle("sound-tick", m.sound_tick(), m.sound_tick_note(), prefs.tick, (on) =>
			system.setTick(on),
		)}
	{/if}
	{@render volume(
		"cue",
		"cue-volume",
		m.sound_cue_volume(),
		m.sound_cue_quieter(),
		m.sound_cue_louder(),
	)}
	{@render volume(
		"ambient",
		"ambient-volume",
		m.sound_ambient_volume(),
		m.sound_ambient_quieter(),
		m.sound_ambient_louder(),
	)}
	{#if !silent}
		{@render volume(
			"voice",
			"voice-volume",
			m.sound_voice_volume(),
			m.sound_voice_quieter(),
			m.sound_voice_louder(),
		)}
	{/if}

	<!-- The choices a new reader never has to make sit one level in. -->
	<details class="more">
		<summary class="label">{m.sound_more()}</summary>
		<fieldset class="sets">
			<legend class="label">{m.sound_set()}</legend>
			{#each SOUND_SET_IDS as set (set)}
				<div class="row">
					<label class="check label set">
						<input
							type="radio"
							name="sound-set"
							value={set}
							checked={prefs.soundSet === set}
							aria-describedby="sound-set-{set}-note"
							onchange={() => system.setSoundSet(set)}
						/>
						{setName(set)}
					</label>
					<button
						type="button"
						class="segment border-2 border-ink"
						aria-label={m.sound_preview_label({ name: setName(set) })}
						data-sound="none"
						onclick={() => system.preview(set)}>{m.sound_preview()}</button
					>
					<p id="sound-set-{set}-note" class="caption note text-ink-2">{setNote(set)}</p>
				</div>
			{/each}
		</fieldset>
		<fieldset class="sets">
			<legend class="label">{m.sound_beds()}</legend>
			<p id="sound-beds-note" class="caption note text-ink-2">{m.sound_beds_note()}</p>
			{#each BED_IDS as bed (bed)}
				<div class="row">
					<label class="check label set">
						<input
							type="checkbox"
							checked={prefs.beds.includes(bed)}
							aria-describedby="sound-beds-note"
							onchange={(event) => system.setBed(bed, event.currentTarget.checked)}
						/>
						{bedName(bed)}
					</label>
					<button
						type="button"
						class="segment border-2 border-ink"
						aria-label={m.sound_preview_label({ name: bedName(bed) })}
						data-sound="none"
						onclick={() => system.previewBed(bed)}>{m.sound_preview()}</button
					>
				</div>
			{/each}
			<div class="caption credits text-ink-2" data-testid="bed-credits">
				<p>{m.sound_credits()}</p>
				<ul>
					{#each RECORDED_BEDS as bed (bed)}
						{@const { title, author, freesound } = RECORDINGS[bed].credit}
						<li>
							{m.sound_credit({ bed: bedName(bed), title, author })} (<a
								class="underline"
								href="https://freesound.org/s/{freesound}/"
								target="_blank"
								rel="noopener noreferrer">freesound.org/s/{freesound}</a
							>)
						</li>
					{/each}
				</ul>
			</div>
		</fieldset>
		{#if silent}
			<div class="row">
				<span id="tick-pitch-label" class="label">{m.sound_tick_pitch()}</span>
				<span class="steps">
					<button
						type="button"
						class="stepper"
						aria-label={m.sound_tick_lower()}
						disabled={prefs.tickPitch <= MIN_TICK_PITCH}
						onclick={() => system.setTickPitch(prefs.tickPitch - PITCH_STEP)}>−</button
					>
					<output class="value" data-testid="tick-pitch" aria-labelledby="tick-pitch-label"
						>{m.sound_tick_pitch_value({ pitch: prefs.tickPitch.toFixed(1) })}</output
					>
					<button
						type="button"
						class="stepper"
						aria-label={m.sound_tick_higher()}
						disabled={prefs.tickPitch >= MAX_TICK_PITCH}
						onclick={() => system.setTickPitch(prefs.tickPitch + PITCH_STEP)}>+</button
					>
				</span>
			</div>
		{/if}
	</details>

	<!-- The sound of an achievement unlocking at the end of a Session. -->
	<details class="more">
		<summary class="label">{m.sound_unlock_more()}</summary>
		<fieldset class="sets">
			<legend class="label">{m.sound_unlock()}</legend>
			{#each UNLOCK_CHIME_IDS as chime (chime)}
				<div class="row">
					<label class="check label set">
						<input
							type="radio"
							name="sound-unlock"
							value={chime}
							checked={prefs.unlockChime === chime}
							aria-describedby="sound-unlock-{chime}-note"
							onchange={() => system.setUnlockChime(chime)}
						/>
						{chimeName(chime)}
					</label>
					<button
						type="button"
						class="segment border-2 border-ink"
						aria-label={m.sound_preview_label({ name: chimeName(chime) })}
						data-sound="none"
						onclick={() => system.previewUnlock(chime)}>{m.sound_preview()}</button
					>
					<p id="sound-unlock-{chime}-note" class="caption note text-ink-2">{chimeNote(chime)}</p>
				</div>
			{/each}
		</fieldset>
		{@render toggle("sound-sweep", m.sound_sweep(), m.sound_sweep_note(), prefs.sweepTick, (on) =>
			system.setSweepTick(on),
		)}
	</details>
</div>

<style>
	.settings {
		display: grid;
		border-top: var(--rule-heavy) solid var(--color-ink);
	}

	.row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		column-gap: var(--spacing-s-2);
		min-height: 52px;
		padding-block: var(--spacing-s-1);
		border-bottom: 2px solid var(--color-ink);
	}

	.steps {
		display: inline-flex;
		align-items: center;
		gap: var(--spacing-s-1);
	}

	.value {
		min-width: 4.5ch;
		text-align: center;
		font-size: 1.25rem;
		font-weight: 800;
		font-feature-settings: "tnum";
	}

	.check {
		cursor: pointer;
	}

	input[type="checkbox"],
	input[type="radio"] {
		width: 24px;
		height: 24px;
		margin: 0;
		accent-color: var(--color-ink);
	}

	.note {
		grid-column: 1 / -1;
		margin: 0;
		max-width: 52ch;
	}

	.more > summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-2);
		min-height: 52px;
		border-bottom: 2px solid var(--color-ink);
		cursor: pointer;
		list-style: none;
	}

	.more > summary::-webkit-details-marker {
		display: none;
	}

	/* A plus that turns to a minus: drawn, so no marker glyph is borrowed from the system. */
	.more > summary::after {
		content: "";
		width: 14px;
		height: 14px;
		flex: none;
		background:
			linear-gradient(currentColor 0 0) center / 14px 2px no-repeat,
			linear-gradient(currentColor 0 0) center / 2px 14px no-repeat;
	}

	.more[open] > summary::after {
		background: linear-gradient(currentColor 0 0) center / 14px 2px no-repeat;
	}

	.sets {
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}

	.sets > legend {
		padding: var(--spacing-s-2) 0 0;
	}

	.sets > .note {
		padding-block: var(--spacing-s-1);
		border-bottom: 2px solid var(--color-ink);
	}

	.credits {
		padding-block: var(--spacing-s-2);
		border-bottom: 2px solid var(--color-ink);
		overflow-wrap: anywhere;
	}

	.credits p,
	.credits ul {
		margin: 0;
		max-width: 52ch;
	}

	.credits ul {
		padding: 0;
		list-style: none;
	}

	.credits li {
		margin-top: var(--spacing-s-1);
	}

	.set {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-height: 44px;
	}
</style>
