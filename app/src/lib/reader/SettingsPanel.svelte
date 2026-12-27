<script lang="ts">
import SoundSettings from "#lib/audio/SoundSettings.svelte";
import PromotionSetting from "#lib/PromotionSetting.svelte";
import { m } from "#lib/paraglide/messages.js";
import { deviceStorage } from "../device-storage.ts";
import { builtinPresetName, modeName } from "./copy.ts";
import DisplaySettings from "./display/DisplaySettings.svelte";
import { DISPLAY_SETTING_IDS, TEXT_SETTING_IDS } from "./display/settings.ts";
import WordSettings from "./display/WordSettings.svelte";
import type { ModeId } from "./modes.ts";
import { POMODORO_SETTING_IDS } from "./pomodoro/settings.ts";
import {
	deletePreset,
	loadPresets,
	PRESET_GROUPS,
	type Preset,
	type PresetGroup,
	type PresetResult,
	type PresetSnapshot,
	type PresetSource,
	renamePreset,
	STEADY_PRESET,
	savePreset,
	savePresets,
	scopePresetSnapshot,
} from "./presets.ts";
import ReadingSettings from "./ReadingSettings.svelte";
import SpeedZones from "./SpeedZones.svelte";
import {
	DEFAULT_READER_SETTINGS,
	PAUSE_VIEWS,
	type PauseView,
	type ReaderSettings,
} from "./settings.ts";
import TintSettings from "./tint/TintSettings.svelte";

let {
	open = $bindable(),
	settings,
	onchange,
	used,
	modes,
	modeId,
	onmode,
	onwpm,
	silent,
	focusOnPlay,
	onfocusonplay,
	checkOffered,
	oncheckoffered,
	snapshot,
	onapply,
}: {
	open: boolean;
	settings: ReaderSettings;
	onchange: (change: Partial<ReaderSettings>) => void;
	/** The settings the open mode reads. Rows for the others are left out. */
	used: readonly string[];
	modes: readonly { id: ModeId }[];
	modeId: ModeId;
	onmode: (id: ModeId) => void;
	onwpm: (wpm: number) => void;
	/** The open mode makes no sound of its own (it runs on the timer Clock). */
	silent: boolean;
	focusOnPlay: boolean;
	onfocusonplay: (on: boolean) => void;
	/** Whether Check yourself is offered, kept on this device. */
	checkOffered: boolean;
	oncheckoffered: (on: boolean) => void;
	/** Everything a preset keeps, as it is now. */
	snapshot: () => PresetSnapshot;
	onapply: (preset: PresetSource) => void;
} = $props();

let close: HTMLButtonElement | undefined = $state();
let resetDialog: HTMLDialogElement | undefined = $state();

function openResetDialog() {
	resetDialog?.showModal();
}

function closeResetDialog() {
	resetDialog?.close();
}

function confirmResetAll() {
	onchange({ ...DEFAULT_READER_SETTINGS });
	onfocusonplay(false);
	oncheckoffered(true);
	status = m.reader_reset_done();
	resetDialog?.close();
}

// Opening moves keyboard focus into the panel, so Tab walks its settings first.
$effect(() => {
	if (open) close?.focus();
});

const pausedName = (view: PauseView) =>
	({
		focus: m.reader_paused_focus(),
		context: m.reader_paused_context(),
		fulltext: m.reader_paused_fulltext(),
	})[view];

const usesWpm = $derived(used.includes("wpm"));
const words = $derived(used.filter((id) => id === "chunkSize"));
// The face, size and spacing, and what marks the pivot, go under Display; what draws the
// word itself goes under Words.
const DISPLAY_IDS: readonly string[] = [
	...TEXT_SETTING_IDS,
	"fontWeight",
	"pivotOffset",
	"orpMark",
	"orpColour",
	"orpGuides",
	"hidePunctuation",
];
const display = $derived(used.filter((id) => DISPLAY_IDS.includes(id)));
const wordAids = $derived(
	used.filter(
		(id) =>
			(DISPLAY_SETTING_IDS as readonly string[]).includes(id) &&
			!DISPLAY_IDS.includes(id),
	),
);
const PACING_IDS: readonly string[] = [
	"smartSpeed",
	"punctuationPauses",
	"sentencePause",
	"paragraphPause",
	"commaPause",
	"asidePause",
	"speedRamp",
	"rampTarget",
	"rampLength",
	"rewindStep",
	"countdown",
];
const pacing = $derived(used.filter((id) => PACING_IDS.includes(id)));

// Presets are kept on this device; every change is saved at once.
let presets = $state.raw<Preset[]>(loadPresets(deviceStorage()));
let name = $state("");
let groups = $state<PresetGroup[]>([...PRESET_GROUPS]);
let problem = $state("");
let status = $state("");
let renaming = $state<string | null>(null);
let newName = $state("");

const groupName = (group: PresetGroup) =>
	({
		pacing: m.preset_group_pacing,
		display: m.preset_group_display,
		sound: m.preset_group_sound,
		mode: m.preset_group_mode,
	})[group]();

function toggleGroup(group: PresetGroup, on: boolean) {
	groups = on
		? PRESET_GROUPS.filter((entry) => entry === group || groups.includes(entry))
		: groups.filter((entry) => entry !== group);
}

const problemFor = (reason: "blank" | "taken" | "missing") =>
	reason === "taken" ? m.preset_taken() : m.preset_blank();

function keep(result: PresetResult): boolean {
	if (!result.ok) {
		problem = problemFor(result.reason);
		return false;
	}
	problem = "";
	presets = result.presets;
	savePresets(deviceStorage(), presets);
	return true;
}

function save(event: SubmitEvent) {
	event.preventDefault();
	if (groups.length === 0) {
		problem = m.preset_groups_none();
		return;
	}
	const result = savePreset(presets, name, {
		...scopePresetSnapshot(snapshot(), groups),
		groups: [...groups],
	});
	if (keep(result)) {
		status = m.preset_saved({ name: name.trim() });
		name = "";
	}
}

function apply(preset: Preset) {
	onapply(preset);
	status = m.preset_applied({ name: preset.name });
}

function applySteady() {
	onapply(STEADY_PRESET);
	status = m.preset_applied({ name: builtinPresetName(STEADY_PRESET.id) });
}

function startRename(preset: Preset) {
	renaming = preset.name;
	newName = preset.name;
	problem = "";
}

function rename(event: SubmitEvent, from: string) {
	event.preventDefault();
	if (keep(renamePreset(presets, from, newName))) renaming = null;
}

function remove(preset: Preset) {
	presets = deletePreset(presets, preset.name);
	savePresets(deviceStorage(), presets);
	status = m.preset_deleted({ name: preset.name });
	if (renaming === preset.name) renaming = null;
}
</script>

<aside
	class="panel border-ink bg-paper text-ink"
	aria-labelledby="settings-title"
	data-testid="settings-panel"
	data-chrome
	hidden={!open}
>
	<div class="head">
		<h2 id="settings-title" class="headline">{m.reader_settings_title()}</h2>
		<button
			type="button"
			class="segment border-2 border-ink"
			aria-label={m.reader_settings_close()}
			bind:this={close}
			onclick={() => (open = false)}>{m.reader_settings_close_button()}</button
		>
	</div>
	<p class="caption text-ink-2">{m.reader_settings_note()}</p>

	<section aria-labelledby="group-modes">
		<h3 id="group-modes" class="group title">{m.reader_group_modes()}</h3>
		<div role="group" aria-labelledby="group-modes" class="segment-group">
			{#each modes as entry (entry.id)}
				<button
					type="button"
					class="segment"
					aria-pressed={entry.id === modeId}
					onclick={() => onmode(entry.id)}>{modeName(entry.id)}</button
				>
			{/each}
		</div>
	</section>

	{#if usesWpm || pacing.length > 0}
		<section aria-labelledby="group-pacing">
			<h3 id="group-pacing" class="group title">{m.reader_group_pacing()}</h3>
			{#if usesWpm}
				<SpeedZones wpm={settings.wpm} onpick={onwpm} />
			{/if}
			{#if pacing.includes("punctuationPauses")}
				<div class="steady">
					<button
						type="button"
						class="segment border-2 border-ink"
						aria-pressed={!settings.punctuationPauses}
						onclick={applySteady}>{builtinPresetName(STEADY_PRESET.id)}</button
					>
					<p class="caption text-ink-2">{m.preset_steady_note()}</p>
				</div>
			{/if}
			<ReadingSettings
				{settings}
				{onchange}
				used={pacing}
				label={m.reader_group_pacing()}
			/>
		</section>
	{/if}

	{#if words.length > 0 || wordAids.length > 0}
		<section aria-labelledby="group-words">
			<h3 id="group-words" class="group title">{m.reader_group_words()}</h3>
			<ReadingSettings {settings} {onchange} used={words} label={m.reader_group_words()} />
			{#if wordAids.length > 0}
				<WordSettings {settings} {onchange} used={wordAids} />
			{/if}
		</section>
	{/if}

	{#if display.length > 0}
		<section aria-labelledby="group-display">
			<h3 id="group-display" class="group title">{m.reader_group_display()}</h3>
			<DisplaySettings {settings} {onchange} used={display} />
		</section>
	{/if}

	{#if used.includes("pauseView")}
		<section aria-labelledby="group-paused">
			<h3 id="group-paused" class="group title">{m.reader_group_paused()}</h3>
			<fieldset class="choices" aria-describedby="paused-note">
				<legend class="sr-only">{m.reader_group_paused()}</legend>
				{#each PAUSE_VIEWS as view (view)}
					<label class="check label">
						<input
							type="radio"
							name="pause-view"
							value={view}
							checked={settings.pauseView === view}
							onchange={() => onchange({ pauseView: view })}
						/>
						{pausedName(view)}
					</label>
				{/each}
			</fieldset>
			<p id="paused-note" class="caption text-ink-2">{m.reader_paused_note()}</p>
		</section>
	{/if}

	<section aria-labelledby="group-features">
		<h3 id="group-features" class="group title">{m.reader_group_features()}</h3>
		<div class="rows">
			<label class="check label">
				<input
					type="checkbox"
					checked={settings.showProgress}
					onchange={(event) => onchange({ showProgress: event.currentTarget.checked })}
				/>
				{m.reader_show_progress()}
			</label>
			<label class="check label">
				<input
					type="checkbox"
					checked={settings.showKeytips}
					aria-describedby="keytips-note"
					onchange={(event) => onchange({ showKeytips: event.currentTarget.checked })}
				/>
				{m.reader_show_keytips()}
			</label>
			<p id="keytips-note" class="caption text-ink-2">{m.reader_show_keytips_note()}</p>
			<label class="check label">
				<input
					type="checkbox"
					checked={focusOnPlay}
					onchange={(event) => onfocusonplay(event.currentTarget.checked)}
				/>
				{m.reader_focus_on_play()}
			</label>
			<label class="check label">
				<input
					type="checkbox"
					checked={checkOffered}
					aria-describedby="check-offer-note"
					onchange={(event) => oncheckoffered(event.currentTarget.checked)}
				/>
				{m.check_setting()}
			</label>
			<p id="check-offer-note" class="caption text-ink-2">{m.check_setting_note()}</p>
			<label class="check label">
				<input
					type="checkbox"
					checked={settings.removeCitations}
					aria-describedby="citations-note"
					onchange={(event) => onchange({ removeCitations: event.currentTarget.checked })}
				/>
				{m.reader_remove_citations()}
			</label>
			<p id="citations-note" class="caption text-ink-2">{m.reader_remove_citations_note()}</p>
			{#if open}
				<PromotionSetting />
			{/if}
		</div>
	</section>

	<section aria-labelledby="group-pomodoro">
		<h3 id="group-pomodoro" class="group title">{m.reader_group_pomodoro()}</h3>
		<ReadingSettings
			{settings}
			{onchange}
			used={POMODORO_SETTING_IDS}
			label={m.reader_group_pomodoro()}
		/>
	</section>

	<section aria-labelledby="group-audio">
		<h3 id="group-audio" class="group title">{m.reader_group_audio()}</h3>
		<SoundSettings {silent} />
		{#if !silent}
			<p class="caption text-ink-2">{m.reader_voices_note()}</p>
		{/if}
	</section>

	<TintSettings {settings} {onchange} />

	<section aria-labelledby="group-presets">
		<h3 id="group-presets" class="group title">{m.reader_group_presets()}</h3>
		<form class="save" onsubmit={save}>
			<label class="label" for="preset-name">{m.preset_name_label()}</label>
			<input
				id="preset-name"
				class="field border-2 border-ink bg-paper text-ink"
				maxlength="40"
				autocomplete="off"
				bind:value={name}
			/>
			<fieldset class="preset-groups">
				<legend class="label">{m.preset_groups_label()}</legend>
				{#each PRESET_GROUPS as group (group)}
					<label class="check label">
						<input
							type="checkbox"
							checked={groups.includes(group)}
							onchange={(event) =>
								toggleGroup(group, event.currentTarget.checked)}
						/>
						{groupName(group)}
					</label>
				{/each}
			</fieldset>
			<button type="submit" class="segment border-2 border-ink">{m.preset_save()}</button>
		</form>
		{#if problem}
			<p role="alert" class="label text-red-ink">{problem}</p>
		{/if}
		<p role="status" class="sr-only">{status}</p>
		{#if presets.length === 0}
			<p class="caption text-ink-2">{m.preset_empty()}</p>
		{:else}
			<ul class="presets" data-testid="presets">
				{#each presets as preset (preset.name)}
					<li class="preset">
						{#if renaming === preset.name}
							<form class="save" onsubmit={(event) => rename(event, preset.name)}>
								<label class="sr-only" for="preset-rename">{m.preset_rename_label({ name: preset.name })}</label>
								<input
									id="preset-rename"
									class="field border-2 border-ink bg-paper text-ink"
									maxlength="40"
									autocomplete="off"
									bind:value={newName}
								/>
								<button type="submit" class="segment border-2 border-ink">{m.preset_rename_save()}</button>
								<button type="button" class="segment border-2 border-ink" onclick={() => (renaming = null)}
									>{m.preset_cancel()}</button
								>
							</form>
						{:else}
							<span class="name label">{preset.name}</span>
							<span class="actions">
								<button
									type="button"
									class="segment border-2 border-ink"
									aria-label={m.preset_apply_label({ name: preset.name })}
									onclick={() => apply(preset)}>{m.preset_apply()}</button
								>
								<button
									type="button"
									class="segment border-2 border-ink"
									aria-label={m.preset_rename_label({ name: preset.name })}
									onclick={() => startRename(preset)}>{m.preset_rename()}</button
								>
								<button
									type="button"
									class="segment border-2 border-ink"
									aria-label={m.preset_delete_label({ name: preset.name })}
									onclick={() => remove(preset)}>{m.preset_delete()}</button
								>
							</span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<section aria-labelledby="group-reset">
		<h3 id="group-reset" class="group title">{m.reader_group_reset()}</h3>
		<p class="caption text-ink-2">{m.reader_reset_all_note()}</p>
		<button
			type="button"
			class="segment reset-btn border-2 border-ink"
			data-testid="reset-all-settings"
			onclick={openResetDialog}>{m.reader_reset_all()}</button
		>
	</section>

	<section aria-labelledby="group-classic">
		<h3 id="group-classic" class="group title">{m.reader_group_classic()}</h3>
		<p class="caption text-ink-2">{m.reader_classic_note()}</p>
		<!-- Classic is its own build, not a route of this app: a full page load, never the client router. -->
		<a class="classic label underline" href="/classic/" data-sveltekit-reload>{m.reader_classic_link()}</a>
	</section>
</aside>

<dialog
	bind:this={resetDialog}
	class="reset-dialog border-2 border-ink bg-paper text-ink"
	aria-labelledby="reset-dialog-title"
	aria-describedby="reset-dialog-body"
>
	<h2 id="reset-dialog-title" class="title">{m.reader_reset_confirm_title()}</h2>
	<p id="reset-dialog-body" class="label text-ink-2">{m.reader_reset_confirm_body()}</p>
	<div class="reset-dialog-actions">
		<button type="button" class="segment border-2 border-ink" onclick={closeResetDialog}>
			{m.reader_reset_cancel()}
		</button>
		<button
			type="button"
			class="segment border-2 border-ink bg-ink text-paper"
			data-testid="confirm-reset-all-settings"
			onclick={confirmResetAll}
		>
			{m.reader_reset_confirm_action()}
		</button>
	</div>
</dialog>

<style>
	/* A sheet over the foot of the screen on a phone; a sidebar down the right from 861px,
	   with the page moved over to make room. Either way it is fixed, so opening it never
	   makes the page scroll, and the reading surface stays in view to show each change. */
	:global(:root) {
		--settings-width: min(26rem, 40vw);
	}

	.panel {
		position: fixed;
		inset-inline: 0;
		bottom: 0;
		z-index: 20;
		display: grid;
		align-content: start;
		gap: var(--spacing-s-3);
		max-height: 50dvh;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: var(--spacing-s-3) var(--spacing-gutter) var(--spacing-s-4);
		border-top: var(--rule-heavy) solid;
	}

	@media (min-width: 861px) {
		.panel {
			inset-block: 0;
			left: auto;
			width: var(--settings-width);
			max-height: none;
			border-top: 0;
			border-left: var(--rule-heavy) solid;
		}

		:global(body:has([data-testid="settings-panel"]:not([hidden]))) {
			padding-inline-end: var(--settings-width);
		}
	}

	.panel[hidden] {
		display: none;
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-1);
	}

	/* The panel is narrow at every viewport, so its headline does not grow with the page. */
	.head .headline {
		margin: 0;
		font-size: 1.875rem;
	}

	section {
		display: grid;
		gap: var(--spacing-s-1);
		min-width: 0;
	}

	.group {
		margin: 0;
		padding-bottom: var(--spacing-s-1);
		border-bottom: var(--rule-heavy) solid var(--color-ink);
	}

	/* The heading's rule already opens the group. */
	.group + :global(.settings),
	.group + :global(div > .zones) {
		border-top: 0;
	}

	.caption {
		margin: 0;
	}

	.choices {
		display: flex;
		flex-wrap: wrap;
		gap: var(--spacing-s-2);
		margin: 0;
		padding: 0;
		border: 0;
	}

	.rows {
		display: grid;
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
		accent-color: var(--color-ink);
	}

	.save {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--spacing-s-1);
	}

	.save > label {
		width: 100%;
	}

	.preset-groups {
		display: flex;
		flex-wrap: wrap;
		flex-basis: 100%;
		gap: 0 var(--spacing-s-2);
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}

	.preset-groups > legend {
		width: 100%;
		padding: 0;
	}

	.steady {
		display: grid;
		justify-items: start;
		gap: var(--spacing-s-1);
	}

	.field {
		flex: 1 1 10rem;
		min-width: 0;
		min-height: 44px;
		padding-inline: var(--spacing-s-1);
		font: inherit;
	}

	.classic {
		display: inline-flex;
		align-items: center;
		justify-self: start;
		min-height: 44px;
	}

	.presets {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
		border-top: 2px solid var(--color-ink);
	}

	.preset {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-1);
		padding-block: var(--spacing-s-1);
		border-bottom: 2px solid var(--color-ink);
	}

	.name {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--spacing-s-1);
	}
	.reset-btn {
		justify-self: start;
		margin-top: var(--spacing-s-1);
		padding: 0.45rem 0.9rem;
	}

	.reset-dialog {
		margin: auto;
		max-width: min(26rem, calc(100vw - 2rem));
		padding: var(--spacing-s-3);
	}

	.reset-dialog::backdrop {
		background: color-mix(in srgb, var(--color-ink) 45%, transparent);
	}

	.reset-dialog-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--spacing-s-2);
		margin-top: var(--spacing-s-3);
	}

	.reset-dialog-actions .segment {
		padding: 0.45rem 0.95rem;
	}
</style>
