<script lang="ts">
import { onMount, type Snippet, tick, untrack } from "svelte";
import { onSignedInChange } from "#lib/account/signed-in.ts";
import SoundSettings from "#lib/audio/SoundSettings.svelte";
import FeedbackButton from "#lib/feedback/FeedbackButton.svelte";
import Icon from "#lib/Icon.svelte";
import PromotionSetting from "#lib/PromotionSetting.svelte";
import { m } from "#lib/paraglide/messages.js";
import { readAiUsage, withdrawAiPermission } from "../ai/client.ts";
import { aiFeatures } from "../ai/features.svelte.ts";
import {
	loadAiWithdrawPending,
	onAiPermissionChange,
	saveAiWithdrawPending,
} from "../ai/prefs.ts";
import {
	deviceStorage,
	isRecord,
	readJson,
	writeJson,
} from "../device-storage.ts";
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
	modeSwitch,
	muted,
	ontogglemute,
	modeId,
	onmode,
	onwpm,
	silent,
	focusOnPlay,
	onfocusonplay,
	checkOffered,
	oncheckoffered,
	aiHidden,
	onaihidden,
	snapshot,
	onapply,
	onreset,
	offersUsual = false,
	onusual,
	onfeedback,
}: {
	open: boolean;
	settings: ReaderSettings;
	onchange: (change: Partial<ReaderSettings>) => void;
	/** The settings the open mode reads. Rows for the others are left out. */
	used: readonly string[];
	modeSwitch: HTMLDivElement | undefined;
	muted: boolean;
	ontogglemute: () => void;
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
	/** Whether "Hide AI features" is on, kept on this device. */
	aiHidden: boolean;
	onaihidden: (hidden: boolean) => void;
	/** Everything a preset keeps, as it is now. */
	snapshot: () => PresetSnapshot;
	onapply: (preset: PresetSource) => void;
	/** "Reset all settings": every setting to its default, the Usual Speed with them. */
	onreset: () => void;
	/** The open text's speed is not the Usual Speed: offer to make it so. */
	offersUsual?: boolean;
	onusual?: () => void;
	/** Feedback is opening: the reader stops the words first. */
	onfeedback?: () => void;
} = $props();

// Which AI features are on, read each time the panel opens: a flag that arrives while it is
// open never adds a setting under the reader's pointer. With neither on, there is no AI setting.
let aiOn = $state({ quiz: false, catchUp: false });
let quizPermitted = $state(false);
let withdrawPending = $state(false);
let withdrawingQuiz = $state(false);
let aiPermissionNote = $state("");
let aiPermissionProblem = $state("");
let hideAiInput = $state<HTMLInputElement>();
let withdrawButton = $state<HTMLButtonElement>();
let withdrawStatus = $state<HTMLParagraphElement>();
let permController: AbortController | undefined;
let hideSeq = 0;

async function refreshQuizPermission(quizOn = aiOn.quiz) {
	permController?.abort();
	if (!quizOn) {
		quizPermitted = false;
		return;
	}
	const control = new AbortController();
	permController = control;
	const read = await readAiUsage(fetch, control.signal, "quiz");
	if (permController !== control) return;
	if (read.ok) {
		quizPermitted = read.value.permission;
		if (!read.value.permission && !aiOn.catchUp && withdrawPending) {
			withdrawPending = false;
			saveAiWithdrawPending(deviceStorage(), false);
			aiPermissionProblem = "";
		}
	} else if (read.error === "signed_out") {
		quizPermitted = false;
		if (withdrawPending) {
			withdrawPending = false;
			saveAiWithdrawPending(deviceStorage(), false);
			aiPermissionProblem = "";
		}
	} else {
		quizPermitted = false;
	}
}

async function toggleAiHidden(hidden: boolean) {
	const seq = ++hideSeq;
	onaihidden(hidden);
	aiPermissionNote = "";
	aiPermissionProblem = "";
	if (!hidden) {
		withdrawingQuiz = false;
		withdrawPending = false;
		saveAiWithdrawPending(deviceStorage(), false);
		void refreshQuizPermission();
		return;
	}
	withdrawingQuiz = true;
	const res = await withdrawAiPermission("all", fetch);
	if (seq !== hideSeq) return;
	withdrawingQuiz = false;
	if (res.ok) {
		quizPermitted = false;
		withdrawPending = false;
		saveAiWithdrawPending(deviceStorage(), false);
		aiPermissionNote = m.ai_withdraw_done();
	} else if (res.error === "signed_out") {
		quizPermitted = false;
		withdrawPending = false;
		saveAiWithdrawPending(deviceStorage(), false);
	} else {
		withdrawPending = true;
		saveAiWithdrawPending(deviceStorage(), true);
		aiPermissionProblem = m.ai_hide_withdraw_failed();
	}
}

async function withdrawQuiz() {
	if (withdrawingQuiz) return;
	const held = document.activeElement === withdrawButton;
	withdrawingQuiz = true;
	aiPermissionProblem = "";
	aiPermissionNote = "";
	const res = await withdrawAiPermission(aiHidden ? "all" : "quiz", fetch);
	withdrawingQuiz = false;
	if (res.ok) {
		quizPermitted = false;
		withdrawPending = false;
		saveAiWithdrawPending(deviceStorage(), false);
		aiPermissionNote = m.ai_withdraw_done();
		if (held) {
			await tick();
			withdrawStatus?.focus();
		}
	} else if (res.error === "signed_out") {
		quizPermitted = false;
		withdrawPending = false;
		saveAiWithdrawPending(deviceStorage(), false);
		if (held) {
			await tick();
			hideAiInput?.focus();
		}
	} else {
		if (aiHidden) {
			withdrawPending = true;
			saveAiWithdrawPending(deviceStorage(), true);
			aiPermissionProblem = m.ai_hide_withdraw_failed();
		} else {
			aiPermissionProblem = m.ai_withdraw_failed();
		}
		if (held) {
			await tick();
			withdrawButton?.focus();
		}
	}
}

$effect.pre(() => {
	if (open) aiOn = untrack(() => ({ ...aiFeatures }));
});

$effect(() => {
	if (open) {
		const quizOn = untrack(() => aiOn.quiz);
		const hiddenNow = untrack(() => aiHidden);
		const pending = hiddenNow && loadAiWithdrawPending(deviceStorage());
		withdrawPending = pending;
		if (!hiddenNow) saveAiWithdrawPending(deviceStorage(), false);
		aiPermissionNote = "";
		aiPermissionProblem = pending ? m.ai_hide_withdraw_failed() : "";
		void refreshQuizPermission(quizOn);
		return () => permController?.abort();
	}
	permController?.abort();
});

onMount(() => {
	const stopPerm = onAiPermissionChange(() => {
		if (open && !withdrawingQuiz) void refreshQuizPermission();
	});
	const stopSignIn = onSignedInChange(() => {
		if (open) void refreshQuizPermission();
	});
	return () => {
		permController?.abort();
		stopPerm();
		stopSignIn();
	};
});

let close: HTMLButtonElement | undefined = $state();
let resetDialog: HTMLDialogElement | undefined = $state();

const GROUPS_KEY = "speeedy.settings.groups";
const saved = readJson(deviceStorage(), GROUPS_KEY);
let expanded = $state<Record<string, unknown>>(isRecord(saved) ? saved : {});

function isOpen(id: string) {
	const value = expanded[id];
	return typeof value === "boolean" ? value : id === "quick";
}

function expand(id: string, show: boolean) {
	expanded[id] = show;
	// Another tab may have saved since this one opened: change only this group.
	const stored = readJson(deviceStorage(), GROUPS_KEY);
	writeJson(deviceStorage(), GROUPS_KEY, {
		...(isRecord(stored) ? stored : {}),
		[id]: show,
	});
}

async function jumpToQuick(id: string) {
	expand("quick", true);
	await tick();
	const target = document.getElementById(id);
	// With Dyslexia font on, only the size can be changed.
	if (target?.matches(":disabled"))
		document.getElementById("setting-textSize")?.focus();
	else target?.focus();
}

// A phone held sideways, or extra rows above the reader, can put its switch behind the
// sheet. Measured with the page at the top, so scrolling never adds or removes the group.
let panel = $state<HTMLElement>();
let covered = $state(false);

function measureCover() {
	if (!open || !panel || !modeSwitch) return;
	const sheetTop = panel.getBoundingClientRect().top;
	const switchFoot = modeSwitch.getBoundingClientRect().bottom + window.scrollY;
	const next = sheetTop > 0 && switchFoot > sheetTop;
	// The group is about to go: keep the reader's place in the panel.
	if (!next && document.activeElement?.closest("#group-modes, #settings-modes"))
		close?.focus();
	covered = next;
}

$effect(() => {
	if (!open || !panel) return;
	const resize = new ResizeObserver(measureCover);
	resize.observe(panel);
	return () => resize.disconnect();
});

function openResetDialog() {
	resetDialog?.showModal();
}

function closeResetDialog() {
	resetDialog?.close();
}

function confirmResetAll() {
	onreset();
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
const QUICK_DISPLAY_IDS: readonly string[] = ["fontFamily", "textSize"];
const quickDisplay = $derived(
	used.filter((id) => QUICK_DISPLAY_IDS.includes(id)),
);
const display = $derived(
	used.filter(
		(id) => DISPLAY_IDS.includes(id) && !QUICK_DISPLAY_IDS.includes(id),
	),
);
const wordAids = $derived(
	used.filter(
		(id) =>
			(DISPLAY_SETTING_IDS as readonly string[]).includes(id) &&
			!DISPLAY_IDS.includes(id),
	),
);
const PACING_IDS: readonly string[] = [
	"smartSpeed",
	"sentencePause",
	"paragraphPause",
	"commaPause",
	"asidePause",
	"speedRamp",
	"rampTarget",
	"rampLength",
	"rewindStep",
	"countdown",
	"backToSentence",
];
const usesPauses = $derived(used.includes("punctuationPauses"));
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

<svelte:window onresize={measureCover} />

{#snippet group(id: string, title: string, content: Snippet, summary = "")}
	{@const shown = isOpen(id)}
	<section aria-labelledby="group-{id}">
		<h3 class="group title">
			<button
				type="button"
				id="group-{id}"
				aria-expanded={shown}
				aria-controls="settings-{id}"
				aria-describedby={!shown && summary ? `summary-${id}` : undefined}
				onclick={() => expand(id, !shown)}
			>
				<span class="group-name">{title}</span>
				{#if !shown && summary}
					<span id="summary-{id}" aria-hidden="true" class="caption text-ink-2">{summary}</span>
				{/if}
				<Icon name={shown ? "minus" : "plus"} />
			</button>
		</h3>
		<div
			hidden={shown ? undefined : "until-found"}
			onbeforematch={() => expand(id, true)}
			id="settings-{id}"
			class="contents-grid"
		>
			{@render content()}
		</div>
	</section>
{/snippet}

{#snippet jump(target: string, setting: string)}
	<button type="button" class="jump label underline" onclick={() => jumpToQuick(target)}>
		{m.reader_quick_jump({ setting })}
	</button>
{/snippet}

<aside
	bind:this={panel}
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

	{#snippet quickRows()}
		<DisplaySettings {modeId} {settings} {onchange} used={quickDisplay} />
		{#if usesPauses}
			<label class="check label quick-check">
				{m.reader_punctuation()}
				<input
					type="checkbox"
					id="setting-punctuationPauses"
					checked={settings.punctuationPauses}
					aria-describedby="punctuation-note"
					onchange={(event) => onchange({ punctuationPauses: event.currentTarget.checked })}
				/>
			</label>
		{/if}
		<div class="quick-actions">
			<button type="button" class="jump label underline" popovertarget="theme-picker">{m.reader_quick_theme()}</button>
			<label class="check label quick-check">
				{m.sound_mute()}
				<input type="checkbox" id="sound-mute" checked={muted} onchange={ontogglemute} aria-describedby="sound-mute-note" />
			</label>
		</div>
	{/snippet}
	{@render group("quick", m.reader_group_quick(), quickRows)}

	{#if covered}
		{#snippet modesRows()}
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
		{/snippet}
		{@render group("modes", m.reader_group_modes(), modesRows)}
	{/if}

	{#if usesWpm || pacing.length > 0}
		{#snippet pacingRows()}
			{#if usesWpm}
				<SpeedZones wpm={settings.wpm} onpick={onwpm} />
				{#if offersUsual}
					<button
						type="button"
						class="text-button usual-speed justify-self-start"
						data-testid="use-for-new-texts"
						onclick={async (event) => {
							// The button goes once the speeds agree: focus moves to the Speed Zones.
							const rows = event.currentTarget.parentElement;
							onusual?.();
							await tick();
							rows?.querySelector<HTMLElement>("button")?.focus();
						}}>{m.reader_use_for_new_texts()}</button
					>
				{/if}
			{/if}
			{#if usesPauses}
				<div class="steady">
					<button
						type="button"
						class="segment border-2 border-ink"
						aria-pressed={!settings.punctuationPauses}
						onclick={applySteady}>{builtinPresetName(STEADY_PRESET.id)}</button
					>
					<p class="caption text-ink-2">{m.preset_steady_note()}</p>
				</div>
				{@render jump("setting-punctuationPauses", m.reader_punctuation())}
				<p id="punctuation-note" class="caption text-ink-2">{m.reader_punctuation_note()}</p>
			{/if}
			<ReadingSettings
				{settings}
				{onchange}
				used={pacing}
				label={m.reader_group_pacing()}
			/>
		{/snippet}
		{@render group("pacing", m.reader_group_pacing(), pacingRows, usesWpm ? `${settings.wpm} ${m.reader_wpm_unit()}` : "")}
	{/if}

	{#if words.length > 0 || wordAids.length > 0}
		{#snippet wordsRows()}
			<ReadingSettings {settings} {onchange} used={words} label={m.reader_group_words()} />
			{#if wordAids.length > 0}
				<WordSettings {settings} {onchange} used={wordAids} />
			{/if}
		{/snippet}
		{@render group("words", m.reader_group_words(), wordsRows)}
	{/if}

	{#if display.length > 0}
		{#snippet displayRows()}
			{@render jump("setting-fontFamily", m.reader_quick_font_size())}
			<DisplaySettings {modeId} {settings} {onchange} used={display} />
		{/snippet}
		{@render group("display", m.reader_group_display(), displayRows)}
	{/if}

	{#if used.includes("pauseView")}
		{#snippet pausedRows()}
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
		{/snippet}
		{@render group("paused", m.reader_group_paused(), pausedRows, pausedName(settings.pauseView))}
	{/if}

	{#snippet featuresRows()}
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
			{#if aiOn.quiz || aiOn.catchUp}
				<label class="check label">
					<input
						type="checkbox"
						checked={aiHidden}
						aria-describedby="ai-hide-note"
						bind:this={hideAiInput}
						onchange={(event) => void toggleAiHidden(event.currentTarget.checked)}
					/>
					{m.ai_hide_setting()}
				</label>
				<p id="ai-hide-note" class="caption text-ink-2">
					{aiOn.quiz && aiOn.catchUp
						? m.ai_hide_note()
						: aiOn.quiz
							? m.ai_hide_note_quiz()
							: m.ai_hide_note_catch_up()}
				</p>
				{#if (aiOn.quiz && quizPermitted) || (aiHidden && withdrawPending)}
					<button
						type="button"
						class="text-button justify-self-start"
						data-testid="ai-withdraw-quiz"
						disabled={withdrawingQuiz}
						bind:this={withdrawButton}
						onclick={withdrawQuiz}>{aiHidden ? m.ai_withdraw_retry() : m.ai_withdraw_quiz()}</button
					>
				{/if}
				{#if aiPermissionNote}
					<p
						role="status"
						class="caption text-ink-2"
						data-testid="ai-withdraw-status"
						tabindex="-1"
						bind:this={withdrawStatus}>{aiPermissionNote}</p
					>
				{/if}
				{#if aiPermissionProblem}
					<p role="alert" class="caption text-red-ink" data-testid="ai-withdraw-problem">{aiPermissionProblem}</p>
				{/if}
			{/if}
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
	{/snippet}
	{@render group("features", m.reader_group_features(), featuresRows)}

	{#snippet pomodoroRows()}
		<ReadingSettings
			{settings}
			{onchange}
			used={POMODORO_SETTING_IDS}
			label={m.reader_group_pomodoro()}
		/>
	{/snippet}
	{@render group("pomodoro", m.reader_group_pomodoro(), pomodoroRows)}

	{#snippet audioRows()}
		{@render jump("sound-mute", m.sound_mute())}
		<p class="caption text-ink-2" id="sound-mute-note">{m.sound_mute_note()}</p>
		<SoundSettings {silent} />
		{#if !silent}
			<p class="caption text-ink-2">{m.reader_voices_note()}</p>
		{/if}
	{/snippet}
	{@render group("audio", m.reader_group_audio(), audioRows)}

	{#snippet comfortRows()}
		<TintSettings {settings} {onchange} />
	{/snippet}
	{@render group("comfort", m.reader_group_comfort(), comfortRows)}

	{#snippet presetsRows()}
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
	{/snippet}
	{@render group("presets", m.reader_group_presets(), presetsRows)}

	{#snippet resetRows()}
		<p class="caption text-ink-2">{m.reader_reset_all_note()}</p>
		<button
			type="button"
			class="segment reset-btn border-2 border-ink"
			data-testid="reset-all-settings"
			onclick={openResetDialog}>{m.reader_reset_all()}</button
		>
	{/snippet}
	{@render group("reset", m.reader_group_reset(), resetRows)}

	{#snippet classicRows()}
		<p class="caption text-ink-2">{m.reader_classic_note()}</p>
		<!-- Classic is its own build, not a route of this app: a full page load, never the client router. -->
		<a class="classic label underline" href="/classic/" data-sveltekit-reload>{m.reader_classic_link()}</a>
	{/snippet}
	{@render group("classic", m.reader_group_classic(), classicRows)}
	<!-- On a phone this is the reader's way to feedback: the bottom bar keeps to reading. -->
	<div class="feedback"><FeedbackButton onopen={onfeedback} /></div>
	<p role="status" class="sr-only">{status}</p>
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
	.feedback {
		display: none;
	}

	@media (max-width: 860px), (max-width: 999px) and (max-height: 480px) {
		.feedback {
			display: block;
			margin-block-start: var(--spacing-s-2);
		}
	}

	/* A sheet over the foot of the screen on a phone; a sidebar down the right from 861px,
	   with the page moved over to make room. A phone on its side has no room to move over. Either way it is fixed, so opening it never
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
		grid-template-columns: minmax(0, 1fr);
		max-height: 50dvh;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: var(--spacing-s-1) var(--spacing-gutter);
		border-top: var(--rule-heavy) solid;
	}

	@media (min-width: 861px) and (min-height: 481px), (min-width: 1000px) {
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
		font-size: var(--type-title);
	}

	.head + .caption {
		margin-bottom: var(--spacing-s-1);
	}

	.contents-grid:not([hidden]) {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--spacing-s-1);
		padding-block: var(--spacing-s-1) var(--spacing-s-2);
	}

	.group {
		margin: 0;
		font-size: var(--type-lead);
		font-weight: 700;
	}

	.group button {
		border-bottom: var(--rule-heavy) solid var(--color-ink);
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		text-align: start;
		width: 100%;
		min-height: 44px;
		font: inherit;
		cursor: pointer;
	}

	.group button:hover {
		background: var(--color-paper-2);
	}

	.group-name {
		margin-inline-end: auto;
	}

	.group button :global(svg) {
		flex-shrink: 0;
	}

	/* Each group already starts with a heavy rule. */
	.contents-grid > :global(.settings),
	.contents-grid > :global(div > .zones) {
		border-top: 0;
	}

	.jump {
		justify-self: start;
		min-height: 44px;
		cursor: pointer;
	}

	#settings-quick {
		gap: 0;
		padding-block: 0 var(--spacing-s-1);
	}

	.quick-check,
	.quick-actions {
		justify-content: space-between;
	}

	.quick-actions {
		display: flex;
		flex-wrap: wrap;
		column-gap: var(--spacing-s-1);
	}

	.quick-check + .quick-actions {
		border-top: 2px solid var(--color-ink);
	}

	#settings-modes .segment-group {
		flex-wrap: wrap;
	}

	#settings-modes .segment {
		flex: 1;
		padding-inline: var(--spacing-s-1);
	}

	.caption {
		margin: 0;
	}

	[data-testid="ai-withdraw-status"]:focus-visible {
		outline: 3px solid var(--color-accent-ink);
		outline-offset: 3px;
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
