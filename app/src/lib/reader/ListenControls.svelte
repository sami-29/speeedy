<script lang="ts">
import Icon from "#lib/Icon.svelte";
import { m } from "#lib/paraglide/messages.js";
import type { OnDeviceState } from "#lib/voice/on-device.ts";
import VoiceHours from "#lib/voice/VoiceHours.svelte";
import type { VoiceHours as Usage } from "#lib/voice/voice-hours.ts";
import { type ListenViewChoice, RATE_MAX, RATE_MIN } from "./listen/prefs.ts";
import { SLEEP_MINUTES, type SleepChoice } from "./listen/sleep.ts";
import type { VoiceLike } from "./listen/voices.ts";

let {
	canSpeak,
	view = "fulltext",
	onview = () => {},
	voices,
	servers,
	english,
	hours,
	serverNote,
	pending,
	showNotice,
	onconsent,
	selected,
	rate,
	onvoice,
	onrate,
	sleep = undefined,
	sleepMinutes = null,
	onsleep = () => {},
	languageNote = null,
	sentenceNote = false,
	sentenceOnly = false,
	offerDevice = null,
	onusedevice = () => {},
	problem = null,
	device = undefined,
	ondownload = () => {},
	deviceNote = null,
}: {
	canSpeak: boolean;
	/** How Listen shows the text: running text, or the spoken word alone. */
	view?: ListenViewChoice;
	onview?: (view: ListenViewChoice) => void;
	/** The voices to choose from. */
	voices: readonly VoiceLike[];
	servers: readonly VoiceLike[];
	english: boolean;
	hours: Usage | undefined;
	serverNote: string | null;
	pending: string | undefined;
	showNotice: boolean;
	onconsent: (allow: boolean) => void;
	/** The voice in use, or undefined while the browser chooses. */
	selected: VoiceLike | undefined;
	rate: number;
	onvoice: (uri: string | undefined) => void;
	onrate: (direction: 1 | -1) => void;
	/** The sleep timer's choice, where something can speak. */
	sleep?: SleepChoice | undefined;
	/** Whole minutes until a timed sleep timer stops the voice. */
	sleepMinutes?: number | null;
	onsleep?: (choice: SleepChoice) => void;
	/** Why this voice reads this text, for a document that is not in English. */
	languageNote?: string | null;
	/** The voice sends no word boundaries, so a sentence is marked. */
	sentenceNote?: boolean;
	/** The reader chose the One-word view, and the voice cannot say which word it is on. */
	sentenceOnly?: boolean;
	/** The on-device voice, offered with that note: ready to use, or to download first. */
	offerDevice?: "use" | "download" | null;
	onusedevice?: () => void;
	/** What stopped the voice, if something did. */
	problem?: string | null;
	/** The on-device voice, where this text and this browser can use it. */
	device?: OnDeviceState | undefined;
	/** The reader agreed to download the on-device voice. */
	ondownload?: () => void;
	/** Why the on-device voice gave way to the browser's, if it did. */
	deviceNote?: string | null;
} = $props();

let open = $derived(!canSpeak);

const asChoice = (value: string): SleepChoice =>
	value === "chapter"
		? value
		: (SLEEP_MINUTES.find((minutes) => String(minutes) === value) ?? "off");

/** What stops the voice, for the closed Voice row: a running timer must never be out of sight. */
const sleepNote = $derived(
	sleepMinutes !== null
		? m.listen_sleep_left({ minutes: sleepMinutes })
		: sleep === "chapter"
			? m.listen_sleep_left_chapter()
			: null,
);

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
const downloading = $derived(device?.phase === "downloading");
const share = $derived(
	device && device.totalBytes > 0
		? Math.min(device.loaded / device.totalBytes, 1)
		: 0,
);
</script>

{#snippet options()}
	<div class="row voice">
		<select
			aria-label={m.listen_voice()}
			class="select border-2 border-ink bg-paper text-ink"
			value={pending ?? selected?.voiceURI ?? ""}
			onchange={(event) => onvoice(event.currentTarget.value || undefined)}
		>
			{#if english}
				<optgroup label={m.plus_voices_title()}>
					{#each servers as voice (voice.voiceURI)}
						<option value={voice.voiceURI}>{voice.name}</option>
					{:else}
						<option disabled value="plus">{m.listen_server_plus()}</option>
					{/each}
				</optgroup>
			{/if}
			<optgroup label={m.listen_server_device()}>
				<option value="">{m.listen_voice_default()}</option>
				{#each voices as voice (voice.voiceURI)}
					<option value={voice.voiceURI}>{voice.name}</option>
				{/each}
			</optgroup>
		</select>
		{#if !english}
			<p class="about caption text-ink-2">{m.listen_server_english()}</p>
		{:else if !servers.length}
			<a class="about link" href="/plus">{m.support_plus_link()}</a>
		{:else if pending}
			<div class="about consent">
				{#if showNotice}
					<strong>{m.privacy_voices_consent_head()}</strong>
					<p class="caption text-ink-2">{m.privacy_voices_consent_text()}</p>
				{/if}
				<button type="button" class="text-button" onclick={()=>onconsent(true)}>{m.listen_server_use()}</button>
				<button type="button" class="text-button" onclick={()=>onconsent(false)}>{m.sync_consent_not_now()}</button>
			</div>
		{/if}
	</div>
	{#if hours}
		<div class="row"><VoiceHours {hours} /></div>
	{/if}
	{#if device?.phase === "absent"}
		<div class="row device" data-testid="listen-device">
			<span class="label">{m.listen_on_device()}</span>
			<button type="button" class="ghost" onclick={() => ondownload()}>
				{m.listen_on_device_download({ size: device.totalLabel })}
			</button>
			<p class="caption about text-ink-2">{m.listen_on_device_about({ size: device.totalLabel })}</p>
		</div>
	{/if}
	<div class="row">
		<span id="listen-rate-label" class="label">{m.listen_rate()}</span>
		<span class="steps">
			<button
				type="button"
				class="stepper"
				aria-label={m.listen_rate_slower()}
				disabled={rate <= RATE_MIN}
				onclick={() => onrate(-1)}>−</button
			>
			<output class="value" data-testid="voice-rate" aria-labelledby="listen-rate-label"
				>{m.listen_rate_value({ rate: rate.toFixed(1) })}</output
			>
			<button
				type="button"
				class="stepper"
				aria-label={m.listen_rate_faster()}
				disabled={rate >= RATE_MAX}
				onclick={() => onrate(1)}>+</button
			>
		</span>
	</div>
	{#if sleep !== undefined}
		<div class="row pick">
			<label class="label" for="listen-sleep">{m.listen_sleep()}</label>
			<select
				id="listen-sleep"
				class="select border-2 border-ink bg-paper text-ink"
				value={String(sleep)}
				aria-describedby={sleepMinutes === null ? undefined : "listen-sleep-left"}
				onchange={(event) => onsleep(asChoice(event.currentTarget.value))}
			>
				<option value="off">{m.listen_sleep_off()}</option>
				{#each SLEEP_MINUTES as minutes (minutes)}
					<option value={String(minutes)}
						>{minutes === 60
							? m.listen_sleep_hour()
							: m.listen_sleep_minutes({ minutes })}</option
					>
				{/each}
				<option value="chapter">{m.listen_sleep_chapter()}</option>
			</select>
			{#if sleepMinutes !== null}
				<p id="listen-sleep-left" class="caption about text-ink-2">
					{m.listen_sleep_left({ minutes: sleepMinutes })}
				</p>
			{/if}
		</div>
	{/if}
{/snippet}

<div role="group" aria-label={m.listen_settings_label()} class="settings" data-testid="listen-settings">
	<div class="row view">
		<div class="segment-group views" role="group" aria-label={m.listen_view_label()}>
			<button
				type="button"
				class="segment"
				aria-pressed={view === "fulltext"}
				data-testid="listen-view-fulltext"
				onclick={() => onview("fulltext")}>{m.listen_view_fulltext()}</button
			>
			<button
				type="button"
				class="segment"
				aria-pressed={view === "word"}
				data-testid="listen-view-word"
				onclick={() => onview("word")}>{m.listen_view_word()}</button
			>
		</div>
	</div>
	<button
		type="button"
		class="row disclosure"
		aria-expanded={open}
		aria-controls="listen-options"
		onclick={() => (open = !open)}
	>
		<span class="label">{m.listen_voice()}</span>
		<span class="caption text-ink-2">
			{selected?.name ?? m.listen_voice_default()}
			{#if sleepNote && !open}
				<span class="block" data-testid="listen-sleep-note">{sleepNote}</span>
			{/if}
		</span>
		<Icon name={open ? "minus" : "plus"} size={20} />
	</button>
	{#if device && downloading}
		{@const progress = m.listen_on_device_progress({ loaded: megabytes(device.loaded), size: device.totalLabel })}
		<div class="row device" data-testid="listen-device">
			<span id="listen-device-label" class="label">{m.listen_on_device()}</span>
			<div
				class="track"
				role="progressbar"
				aria-labelledby="listen-device-label"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={Math.round(share * 100)}
				aria-valuetext={progress}
			>
				<div class="fill" style:transform="scaleX({share})"></div>
			</div>
			<p class="caption about text-ink-2">{progress}</p>
		</div>
	{/if}
	<div id="listen-options" hidden={!open}>
		{@render options()}
	</div>
	<div class="notes" role="status">
		{#if serverNote}
			<p class="caption note text-ink-2">{serverNote}</p>
		{/if}
		{#if languageNote}
			<p class="caption note text-ink-2" data-testid="listen-note">{languageNote}</p>
		{/if}
		{#if sentenceOnly}
			<p class="caption note text-ink-2" data-testid="listen-sentence-only">
				{m.listen_note_sentence_only()}
			</p>
		{:else if sentenceNote && !serverNote}
			<p class="caption note text-ink-2">{m.listen_note_sentence()}</p>
		{/if}
		{#if device?.error === "download"}
			<p class="label note text-red-ink" data-testid="listen-device-problem">
				{m.listen_on_device_download_failed()}
			</p>
		{/if}
		{#if deviceNote}
			<p class="caption note text-ink-2" data-testid="listen-device-note">{deviceNote}</p>
		{/if}
		{#if problem}
			<p class="label note text-red-ink" data-testid="listen-problem">{problem}</p>
		{/if}
	</div>
	<!-- Outside the status region, so the note is announced once and the button never with it. -->
	{#if offerDevice}
		<div class="offer">
			<button type="button" class="ghost" data-testid="listen-use-device" onclick={() => onusedevice()}>
				{offerDevice === "download" && device
					? m.listen_note_sentence_download({ size: device.totalLabel.replace(" ", "\u00a0") })
					: m.listen_note_sentence_use()}
			</button>
		</div>
	{/if}
</div>

<style>
	.settings {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}

	/* The two views share the row's width, so each label stays whole on a 320px screen. */
	.row.view {
		grid-template-columns: minmax(0, 1fr);
		min-height: 0;
		padding-block: 4px;
	}

	.views {
		display: grid;
		grid-template-columns: 1fr 1fr;
		width: min(100%, 24rem);
	}

	.row.disclosure {
		grid-template-columns: auto minmax(0, 1fr) auto;
		column-gap: var(--spacing-s-1);
		text-align: start;
		cursor: pointer;
		overflow-wrap: anywhere;
	}

	.disclosure:hover {
		background: var(--color-paper-2);
	}

	/* A voice's name can be long ("Microsoft Aria Online (Natural) - English (United States)"),
	   and a select is as wide as its longest option. The picker takes the row's width and no
	   more, so a narrow screen never scrolls across. */
	.row.voice {
		grid-template-columns: minmax(0, 1fr);
		row-gap: var(--spacing-s-1);
	}

	.voice .select {
		width: 100%;
		font-size: var(--type-body);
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

	/* The sleep timer's select takes what its label leaves and no more. */
	.pick {
		grid-template-columns: auto minmax(0, 1fr);
		row-gap: var(--spacing-s-1);
	}

	.consent .text-button {
		min-height: 44px;
		margin-inline-end: var(--spacing-s-2);
		font-weight: 750;
		text-decoration: underline;
		cursor: pointer;
	}

	.select {
		min-height: 44px;
		min-width: 0;
		max-width: 100%;
		justify-self: end;
		padding: var(--spacing-s-1);
		font-weight: 650;
	}

	.steps {
		display: inline-flex;
		align-items: center;
		gap: var(--spacing-s-1);
	}

	.stepper {
		width: 44px;
		height: 44px;
	}

	.value {
		min-width: 3.5ch;
		text-align: center;
		font-size: 1.25rem;
		font-weight: 800;
		font-feature-settings: "tnum";
	}

	.device {
		row-gap: var(--spacing-s-1);
	}

	.about {
		grid-column: 1 / -1;
		margin: 0;
		max-width: 52ch;
	}

	/* Compact ghost button: a 2px inset ink stroke that fills ink on hover. */
	.ghost {
		min-height: 44px;
		padding-inline: var(--spacing-s-2);
		box-shadow: inset 0 0 0 2px var(--color-ink);
		color: var(--color-ink);
		font-size: var(--type-label);
		font-weight: 750;
		cursor: pointer;
		transition:
			background-color 160ms var(--ease-out),
			color 160ms var(--ease-out);
	}

	.ghost:hover {
		background: var(--color-ink);
		color: var(--color-paper);
	}

	/* The download's progress: an empty light-rule track with a red fill, square like every track. */
	.track {
		width: min(12rem, 40vw);
		height: 8px;
		background: var(--color-rule);
		overflow: hidden;
	}

	.fill {
		height: 100%;
		background: var(--color-red);
		transform-origin: left;
		transition: transform 200ms var(--ease-out);
	}

	@media (prefers-reduced-motion: reduce) {
		.ghost,
		.fill {
			transition: none;
		}
	}

	.notes {
		display: grid;
	}

	.offer {
		padding-block: 0 var(--spacing-s-1);
	}

	.offer .ghost {
		max-width: 100%;
		text-align: start;
		text-wrap: balance;
	}

	.note {
		margin: 0;
		padding-block: var(--spacing-s-1);
		max-width: 52ch;
	}
</style>
