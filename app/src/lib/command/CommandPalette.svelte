<script lang="ts">
import { onMount, tick } from "svelte";
import { audio } from "#lib/audio/instance.ts";
import { readerBridge } from "#lib/command/bridge.svelte.ts";
import {
	buildCommands,
	type CommandAction,
	type CommandItem,
	type PreviewAction,
} from "#lib/command/commands.ts";
import { filterCommands } from "#lib/command/filter.ts";
import { parsePercentInput, parseWpmInput } from "#lib/command/numeric.ts";
import { isFirefox, paletteTrigger } from "#lib/command/trigger.ts";
import { deviceStorage } from "#lib/device-storage.ts";
import { library } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { requestOpenDocument } from "#lib/reader/open-request.ts";
import {
	loadReaderSettings,
	saveReaderMode,
	saveReaderSettings,
} from "#lib/reader/prefs.ts";
import {
	loadPresets,
	type Preset,
	type PresetSource,
	presetChanges,
} from "#lib/reader/presets.ts";
import type { ReaderSettings } from "#lib/reader/settings.ts";
import { recordReaderSettings } from "#lib/reader/synced-settings.ts";
import { theme } from "#lib/theme.svelte.ts";
import { afterNavigate, goto } from "$app/navigation";

const system = audio();
let prefs = $state(system.prefs);
let savedSettings = $state<ReaderSettings>(loadReaderSettings(deviceStorage()));
let savedPresets = $state.raw<Preset[]>(loadPresets(deviceStorage()));
let documents = $state.raw<{ id: string; title: string }[]>([]);

let open = $state(false);
let query = $state("");
let active = $state(0);
let mouseMode = $state(false);
let mode = $state<"search" | "input">("search");
let inputCommand = $state<CommandItem | undefined>(undefined);
let inputValue = $state("");
let inputError = $state("");
let stack = $state.raw<{ title: string; items: readonly CommandItem[] }[]>([]);

let dialog = $state<HTMLDialogElement>();
let searchInput = $state<HTMLInputElement>();
let numberInput = $state<HTMLInputElement>();
let results = $state<HTMLDivElement>();

const bridge = $derived(readerBridge.current);
const effectiveSettings = $derived(bridge?.settings ?? savedSettings);
const baseCommands = $derived(
	buildCommands({
		family: theme.chosenFamily,
		savedThemes: theme.listed,
		activeThemeId: theme.active?.id,
		appearance: theme.chosenAppearance,
		soundSet: prefs.soundSet,
		beds: prefs.beds,
		muted: prefs.muted,
		tick: prefs.tick,
		presets: savedPresets,
		documents,
		settings: effectiveSettings,
		reader: bridge
			? {
					modeId: bridge.modeId,
					modes: bridge.modes,
					chapters: bridge.chapters,
					usesWpm: bridge.usesWpm,
					paused: bridge.paused,
					canHighlight: bridge.canHighlight,
					hasSelection: bridge.hasSelection,
				}
			: undefined,
	}),
);
const sourceCommands = $derived(
	stack.length > 0 ? (stack[stack.length - 1]?.items ?? []) : baseCommands,
);
const matches = $derived(filterCommands(sourceCommands, query));
const safeActive = $derived(
	matches.length === 0 ? -1 : Math.min(active, matches.length - 1),
);
const activeInput = $derived(inputCommand?.input);
const activeId = $derived(safeActive >= 0 ? optionId(safeActive) : undefined);

function optionId(index: number): string {
	return `command-option-${index}`;
}

$effect(() => {
	if (matches.length === 0) return;
	if (active >= matches.length) active = matches.length - 1;
});

let previewKey: string | undefined;

function clearPreview(): void {
	theme.clearPreview();
	readerBridge.current?.cancelPreview();
	system.stopPreview();
}

// A navigation while the palette is open must not leave a live preview behind.
afterNavigate(() => {
	clearPreview();
});

function applyPreview(action: PreviewAction): void {
	switch (action.kind) {
		case "theme-family":
			theme.previewFamily(action.family);
			break;
		case "appearance":
			theme.previewAppearance(action.appearance);
			break;
		case "sound-set":
			system.preview(action.set);
			break;
		case "font":
			readerBridge.current?.previewSettings({ fontFamily: action.family });
			break;
	}
}

// Highlighting a command previews it: themes and appearance repaint live, sound sets
// sound, and reading fonts repaint the reader. Moving away or cancelling reverts.
$effect(() => {
	if (!open || mode !== "search") {
		if (previewKey !== undefined) {
			previewKey = undefined;
			clearPreview();
		}
		return;
	}
	const command = matches[safeActive];
	const key = command ? `${stack.length}:${command.id}` : undefined;
	if (key === previewKey) return;
	previewKey = key;
	clearPreview();
	if (command?.preview) applyPreview(command.preview);
});

let scrollRequest = 0;

// Center the highlighted row by hand. scrollIntoView would drag the page's scroll
// ancestors and could move the search field out of view.
$effect(() => {
	const index = safeActive;
	const length = matches.length;
	if (!open || mode !== "search" || mouseMode || index < 0 || length === 0) {
		return;
	}
	const request = ++scrollRequest;
	void tick().then(() => {
		if (request !== scrollRequest || !open || !results) return;
		const row = results.querySelector<HTMLElement>(`[data-index="${index}"]`);
		if (!row) return;
		const listBox = results.getBoundingClientRect();
		const rowBox = row.getBoundingClientRect();
		const centered =
			results.scrollTop +
			(rowBox.top - listBox.top) -
			(listBox.height - rowBox.height) / 2;
		results.scrollTop = Math.max(0, centered);
	});
});

async function refreshDocuments(): Promise<void> {
	try {
		const list = await library().list();
		documents = list.map(({ id, title }) => ({ id, title }));
	} catch {
		documents = [];
	}
}

async function openPalette(): Promise<void> {
	if (open) return;
	savedSettings = loadReaderSettings(deviceStorage());
	savedPresets = loadPresets(deviceStorage());
	open = true;
	mode = "search";
	inputCommand = undefined;
	inputValue = "";
	inputError = "";
	stack = [];
	query = "";
	active = 0;
	mouseMode = false;
	previewKey = undefined;
	await tick();
	if (dialog && !dialog.open) dialog.showModal();
	await tick();
	searchInput?.focus();
	void refreshDocuments();
}

function closePalette(): void {
	if (dialog?.open) dialog.close();
	open = false;
	mode = "search";
	inputCommand = undefined;
	inputValue = "";
	inputError = "";
	stack = [];
	query = "";
	active = 0;
	previewKey = undefined;
	clearPreview();
}

function escapePalette(): void {
	if (mode === "input") {
		closePalette();
		return;
	}
	if (stack.length > 0) {
		stack = stack.slice(0, -1);
		query = "";
		active = 0;
		mouseMode = false;
		previewKey = undefined;
		return;
	}
	closePalette();
}

let escapedViaKeydown = false;

function onCancel(event: Event): void {
	event.preventDefault();
	if (escapedViaKeydown) return;
	escapePalette();
}

function pushSubgroup(command: CommandItem): void {
	if (!command.subgroup || command.subgroup.length === 0) return;
	stack = [...stack, { title: command.label, items: command.subgroup }];
	query = "";
	active = 0;
	mouseMode = false;
	previewKey = undefined;
}

function move(step: number): void {
	if (matches.length === 0) return;
	mouseMode = false;
	const current = Math.max(safeActive, 0);
	active = (current + step + matches.length) % matches.length;
}

function onOptionPointerMove(index: number): void {
	mouseMode = true;
	if (active !== index) active = index;
}

function onSearchInput(event: Event): void {
	query = (event.currentTarget as HTMLInputElement).value;
	active = 0;
	mouseMode = false;
}

function enterInput(command: CommandItem): void {
	if (!command.input) return;
	mode = "input";
	inputCommand = command;
	inputValue = command.input.initial;
	inputError = "";
	previewKey = undefined;
	clearPreview();
	void tick().then(() => {
		numberInput?.focus();
		numberInput?.select();
	});
}

async function openDocument(id: string): Promise<void> {
	try {
		await library().setCurrent(id);
		// On /reader the page stays mounted, so ask it to open the new document instead.
		if (requestOpenDocument()) return;
		await goto(localizeHref("/reader"));
	} catch {
		// The Library is out of reach; nothing to open.
	}
}

function setReaderChange(change: Partial<ReaderSettings>): void {
	const current = readerBridge.current;
	if (current) {
		current.setSettings(change);
		return;
	}
	const before = loadReaderSettings(deviceStorage());
	const next = { ...before, ...change };
	saveReaderSettings(deviceStorage(), next);
	savedSettings = next;
	void Promise.resolve()
		.then(() => recordReaderSettings(library(), before, change))
		.catch(() => undefined);
}

function setWpmValue(wpm: number): void {
	const current = readerBridge.current;
	if (current) {
		current.setWpm(wpm);
		return;
	}
	setReaderChange({ wpm });
}

function applyPreset(preset: PresetSource): void {
	const current = readerBridge.current;
	if (current) {
		current.applyPreset(preset);
		return;
	}
	const changes = presetChanges(preset);
	const before = loadReaderSettings(deviceStorage());
	const next = { ...before, ...changes.settings };
	saveReaderSettings(deviceStorage(), next);
	savedSettings = next;
	if (changes.sound) system.setPrefs(changes.sound);
	if (changes.mode) saveReaderMode(deviceStorage(), changes.mode);
	if (Object.keys(changes.settings).length > 0) {
		void Promise.resolve()
			.then(() => recordReaderSettings(library(), before, changes.settings))
			.catch(() => undefined);
	}
}

async function runAction(action: CommandAction): Promise<void> {
	switch (action.kind) {
		case "theme-family":
			theme.clearPreview();
			theme.setFamily(action.family);
			break;
		case "appearance":
			theme.clearPreview();
			theme.setAppearance(action.appearance);
			break;
		case "sound-set":
			system.setSoundSet(action.set);
			break;
		case "bed":
			system.setBed(action.bed, !prefs.beds.includes(action.bed));
			break;
		case "preset":
			applyPreset(action.preset);
			break;
		case "open-document":
			await openDocument(action.id);
			break;
		case "route":
			await goto(localizeHref(action.path));
			break;
		case "toggle-punctuation":
			setReaderChange({
				punctuationPauses: !effectiveSettings.punctuationPauses,
			});
			break;
		case "toggle-bionic":
			setReaderChange({ bionic: !effectiveSettings.bionic });
			break;
		case "toggle-mute":
			system.setMuted(!system.prefs.muted);
			break;
		case "toggle-word-tick":
			system.setTick(!system.prefs.tick);
			break;
		case "wpm":
			setWpmValue(action.wpm);
			break;
		case "mode":
			readerBridge.current?.selectMode(action.modeId);
			break;
		case "voice-switch":
			readerBridge.current?.switchVoice();
			break;
		case "highlight-sentence":
			readerBridge.current?.highlightSentence();
			break;
		case "highlight-selection":
			readerBridge.current?.highlightSelection();
			break;
		case "chapter":
			readerBridge.current?.jumpToChapter(action.index);
			break;
		case "font":
			setReaderChange({ fontFamily: action.family });
			break;
		case "jump-percent":
			readerBridge.current?.jumpToPercent(action.percent);
			break;
	}
}

async function execute(command: CommandItem): Promise<void> {
	if (command.subgroup) {
		pushSubgroup(command);
		return;
	}
	if (command.input) {
		enterInput(command);
		return;
	}
	if (!command.action) return;
	const action = command.action;
	const sticky = command.sticky === true;
	previewKey = undefined;
	clearPreview();
	if (!sticky) closePalette();
	await runAction(action);
}

function submitInput(): void {
	if (!activeInput) return;
	if (activeInput.kind === "wpm") {
		const parsed = parseWpmInput(inputValue);
		if (!parsed.ok) {
			inputError = m.command_wpm_invalid();
			return;
		}
		closePalette();
		void runAction({ kind: "wpm", wpm: parsed.value });
		return;
	}
	const parsed = parsePercentInput(inputValue);
	if (!parsed.ok) {
		inputError = m.command_percent_invalid();
		return;
	}
	closePalette();
	void runAction({ kind: "jump-percent", percent: parsed.value });
}

function onDialogKeydown(event: KeyboardEvent): void {
	event.stopPropagation();
	if (!open) return;
	if (event.key === "Escape") {
		if (!event.isComposing) {
			event.preventDefault();
			escapedViaKeydown = true;
			queueMicrotask(() => {
				escapedViaKeydown = false;
			});
			escapePalette();
		}
		return;
	}
	if (mode === "input") {
		if (event.key === "Enter" && !event.isComposing) {
			event.preventDefault();
			submitInput();
		}
		return;
	}
	const key = event.key.toLowerCase();
	const mod = event.ctrlKey || event.metaKey;
	if (mod && !event.altKey && (key === "j" || key === "n")) {
		event.preventDefault();
		move(1);
		return;
	}
	if (mod && !event.altKey && (key === "k" || key === "p")) {
		event.preventDefault();
		move(-1);
		return;
	}
	if (event.key === "ArrowDown") {
		event.preventDefault();
		move(1);
		return;
	}
	if (event.key === "ArrowUp") {
		event.preventDefault();
		move(-1);
		return;
	}
	if (event.key === "Tab") {
		event.preventDefault();
		move(event.shiftKey ? -1 : 1);
		return;
	}
	if (event.key === "Enter") {
		event.preventDefault();
		if (event.isComposing) return;
		const command = matches[safeActive];
		if (command) void execute(command);
	}
}

onMount(() => {
	prefs = system.prefs;
	const stopAudio = system.subscribe(() => {
		prefs = system.prefs;
	});
	const firefox = isFirefox(navigator.userAgent);
	const onKey = (event: KeyboardEvent) => {
		if (open || event.defaultPrevented) return;
		const target =
			event.target instanceof HTMLElement ? event.target : undefined;
		const trigger = paletteTrigger(
			event,
			target
				? {
						tagName: target.tagName,
						isContentEditable: target.isContentEditable,
					}
				: undefined,
			firefox,
		);
		if (!trigger) return;
		event.preventDefault();
		event.stopPropagation();
		void openPalette();
	};
	window.addEventListener("keydown", onKey, { capture: true });
	return () => {
		stopAudio();
		window.removeEventListener("keydown", onKey, { capture: true });
		clearPreview();
	};
});
</script>

<dialog
	bind:this={dialog}
	class="palette border-2 border-ink bg-paper text-ink"
	aria-label={m.command_palette_title()}
	onkeydown={onDialogKeydown}
	oncancel={onCancel}
>
	{#if open}
		<div class="box">
			{#if mode === "search"}
				<div class="search">
					{#if stack.length > 0}
						<span class="scope caption">{stack[stack.length - 1]?.title}</span>
					{/if}
					<input
						bind:this={searchInput}
						class="query"
						type="text"
						role="combobox"
						aria-label={m.command_search_label()}
						aria-expanded="true"
						aria-controls="command-results"
						aria-autocomplete="list"
						aria-activedescendant={activeId}
						placeholder={m.command_placeholder()}
						autocomplete="off"
						spellcheck="false"
						value={query}
						oninput={onSearchInput}
					/>
				</div>
				<div
					bind:this={results}
					id="command-results"
					class="results"
					role="listbox"
					aria-label={m.command_palette_title()}
				>
					{#if matches.length === 0}
						<p class="empty caption">{m.command_no_results()}</p>
					{:else}
						{#each matches as command, index (command.id)}
							<button
								type="button"
								role="option"
								id={optionId(index)}
								class="option"
								aria-selected={index === safeActive}
								data-index={index}
								data-sound="none"
								tabindex="-1"
								onpointermove={() => onOptionPointerMove(index)}
								onmousedown={(event) => event.preventDefault()}
								onclick={() => void execute(command)}
							>
								<span class="text">
									<span class="name">{command.label}</span>
									{#if command.hint}
										<span class="hint caption">{command.hint}</span>
									{/if}
								</span>
								{#if command.sticky || command.active === true}
									<span
										class="mark"
										data-on={command.active ? "true" : "false"}
										aria-hidden="true"
									></span>
									<span class="sr-only">
										{command.active ? m.command_on() : m.command_off()}
									</span>
								{/if}
								{#if command.subgroup}
									<span class="more" aria-hidden="true"></span>
								{/if}
							</button>
						{/each}
					{/if}
				</div>
			{:else if activeInput}
				<form
					class="prompt"
					onsubmit={(event) => {
						event.preventDefault();
						submitInput();
					}}
				>
					<label class="label" for="command-input">{activeInput.label}</label>
					<div class="entry">
						<input
							bind:this={numberInput}
							id="command-input"
							class="query"
							type="text"
							inputmode="decimal"
							aria-invalid={inputError ? "true" : undefined}
							aria-describedby={inputError ? "command-input-error" : undefined}
							placeholder={activeInput.placeholder}
							autocomplete="off"
							spellcheck="false"
							bind:value={inputValue}
							oninput={() => {
								inputError = "";
							}}
						/>
						<span class="unit label">{activeInput.unit}</span>
					</div>
					{#if inputError}
						<p id="command-input-error" class="error caption" role="alert">
							{inputError}
						</p>
					{/if}
					<button type="submit" class="sr-only">{m.command_apply()}</button>
				</form>
			{/if}
		</div>
	{/if}
</dialog>

<style>
	.palette {
		position: fixed;
		inset: 12vh auto auto 50%;
		translate: -50% 0;
		width: min(38rem, calc(100vw - 2rem));
		max-width: none;
		margin: 0;
		padding: 0;
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		background: var(--color-paper);
		color: var(--color-ink);
		box-shadow: none;
	}

	.palette::backdrop {
		background: transparent;
	}

	.palette:not([open]) {
		display: none;
	}

	.box {
		display: flex;
		flex-direction: column;
		max-height: min(70dvh, 32rem);
	}

	.search {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		padding: 0 var(--spacing-s-2);
		border-bottom: 2px solid var(--color-ink);
		border-radius: var(--radius-control) var(--radius-control) 0 0;
	}

	.scope {
		flex: none;
		padding-right: var(--spacing-s-1);
		border-right: 2px solid var(--color-rule);
		color: var(--color-ink-2);
	}

	.query {
		flex: 1;
		min-width: 0;
		min-height: 52px;
		padding: var(--spacing-s-2) 0;
		border: 0;
		border-radius: 0;
		background: var(--color-paper);
		color: var(--color-ink);
		font: inherit;
		font-size: var(--type-body);
		font-weight: 650;
	}

	.query::placeholder {
		color: var(--color-ink-3);
	}

	.query:focus-visible {
		outline-offset: -4px;
	}

	.results {
		overflow-y: auto;
		overscroll-behavior: contain;
		border-radius: 0 0 var(--radius-control) var(--radius-control);
	}

	.option {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-2);
		width: 100%;
		min-height: 44px;
		padding: var(--spacing-s-1) var(--spacing-s-2);
		border: 0;
		border-bottom: 2px solid var(--color-rule);
		border-radius: 0;
		background: var(--color-paper);
		color: var(--color-ink);
		font: inherit;
		font-weight: 650;
		text-align: left;
		cursor: pointer;
	}

	.option:last-child {
		border-bottom: 0;
	}

	.option[aria-selected="true"] {
		background: var(--color-ink);
		color: var(--color-paper);
	}

	.text {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 0 var(--spacing-s-1);
		min-width: 0;
	}

	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.hint {
		color: var(--color-ink-2);
		font-weight: 600;
	}

	.option[aria-selected="true"] .hint {
		color: var(--color-paper);
	}

	.mark {
		flex: none;
		width: 0.875rem;
		height: 0.875rem;
		border: 2px solid currentColor;
	}

	.mark[data-on="true"] {
		background: currentColor;
	}

	.more {
		flex: none;
		width: 0.5rem;
		height: 0.5rem;
		border-top: 2px solid currentColor;
		border-right: 2px solid currentColor;
		transform: rotate(45deg);
	}

	.empty {
		margin: 0;
		padding: var(--spacing-s-3) var(--spacing-s-2);
		color: var(--color-ink-2);
	}

	.prompt {
		display: grid;
		gap: var(--spacing-s-1);
		padding: var(--spacing-s-2);
	}

	.entry {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
	}

	.entry .query {
		padding: var(--spacing-s-1) 0;
		border-bottom: 2px solid var(--color-ink);
	}

	.unit {
		flex: none;
		color: var(--color-ink-2);
	}

	.error {
		margin: 0;
		color: var(--color-red-ink);
	}

	@media (max-width: 480px) {
		.palette {
			inset: 8vh auto auto 50%;
			width: min(38rem, calc(100vw - 1rem));
		}
	}
</style>
