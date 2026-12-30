<script lang="ts">
import { resolveSettings } from "@speeedy/engine";
import { m } from "#lib/paraglide/messages.js";
import { theme } from "#lib/theme.svelte.ts";
import NumberRow from "../NumberRow.svelte";
import { engineSettings, type ReaderSettings } from "../settings.ts";
import ColourRow from "./ColourRow.svelte";
import { heldNow } from "./flash.ts";
import SwitchRow from "./SwitchRow.svelte";
import {
	FONT_FAMILIES,
	FONT_NAMES,
	FONT_WEIGHT_RANGE,
	type FontFamily,
	LETTER_SPACING_RANGE,
	MONO_WORD_SCALE,
	PIVOT_OFFSET_RANGE,
	TEXT_SIZE_RANGE,
} from "./settings.ts";

let {
	settings,
	onchange,
	used,
}: {
	settings: ReaderSettings;
	onchange: (change: Partial<ReaderSettings>) => void;
	/** The settings the open mode reads. Rows for the others are left out. */
	used: readonly string[];
} = $props();

const has = (id: keyof ReaderSettings) => used.includes(id);

// Whether these settings hold large words back while playing on this screen. The saved size
// stays as it is; the note by it says why words look smaller at speed.
let width = $state(0);
const held = $derived(
	heldNow(resolveSettings(engineSettings(settings)), {
		width,
		textSize: settings.textSize,
		peripheral: settings.peripheral,
		// The monospace faces are set smaller (`textStyle`), as Speeedy's own is (app.css).
		wordScale:
			theme.family === "speeedy" ||
			(!settings.dyslexiaFont && settings.fontFamily !== "theme")
				? MONO_WORD_SCALE
				: 1,
	}),
);
const fontName = (family: FontFamily) =>
	family === "theme" ? m.reader_font_theme() : FONT_NAMES[family];
</script>

<svelte:window bind:innerWidth={width} />

<div class="settings" role="group" aria-label={m.reader_group_display()}>
	{#if has("fontFamily")}
		<div class="row">
			<label class="label" for="setting-fontFamily">{m.reader_font()}</label>
			<select
				id="setting-fontFamily"
				class="select border-2 border-ink bg-paper text-ink"
				value={settings.fontFamily}
				disabled={settings.dyslexiaFont}
				aria-describedby={settings.dyslexiaFont ? "setting-fontFamily-note" : undefined}
				onchange={(event) =>
					onchange({ fontFamily: event.currentTarget.value as FontFamily })}
			>
				{#each FONT_FAMILIES as family (family)}
					<option value={family}>{fontName(family)}</option>
				{/each}
			</select>
			{#if settings.dyslexiaFont}
				<p id="setting-fontFamily-note" class="caption note text-ink-2">{m.reader_font_off_note()}</p>
			{/if}
		</div>
	{/if}
	{#if has("dyslexiaFont")}
		<SwitchRow
			id="setting-dyslexiaFont"
			label={m.reader_dyslexia()}
			note={m.reader_dyslexia_note()}
			checked={settings.dyslexiaFont}
			onchange={(dyslexiaFont) => onchange({ dyslexiaFont })}
		/>
	{/if}
	{#if has("textSize")}
		<NumberRow
			id="setting-textSize"
			label={m.reader_text_size()}
			note={held ? m.reader_text_size_held_note() : undefined}
			unit="%"
			value={settings.textSize}
			range={TEXT_SIZE_RANGE}
			onchange={(textSize) => onchange({ textSize })}
		/>
	{/if}
	{#if has("fontWeight")}
		<NumberRow
			id="setting-fontWeight"
			label={m.reader_weight()}
			value={settings.fontWeight}
			range={FONT_WEIGHT_RANGE}
			onchange={(fontWeight) => onchange({ fontWeight })}
		/>
	{/if}
	{#if has("letterSpacing")}
		<NumberRow
			id="setting-letterSpacing"
			label={m.reader_spacing()}
			unit="em"
			value={settings.letterSpacing}
			range={LETTER_SPACING_RANGE}
			onchange={(letterSpacing) => onchange({ letterSpacing })}
		/>
	{/if}
	{#if has("pivotOffset")}
		<NumberRow
			id="setting-pivotOffset"
			label={m.reader_offset()}
			note={m.reader_offset_note()}
			unit="%"
			value={settings.pivotOffset}
			range={PIVOT_OFFSET_RANGE}
			onchange={(pivotOffset) => onchange({ pivotOffset })}
		/>
	{/if}
	{#if has("orpMark")}
		<SwitchRow
			id="setting-orpMark"
			label={m.reader_orp_mark()}
			note={m.reader_orp_mark_note()}
			checked={settings.orpMark}
			onchange={(orpMark) => onchange({ orpMark })}
		/>
	{/if}
	{#if has("orpColour") && (settings.orpMark || settings.orpGuides)}
		<ColourRow
			id="setting-orpColour"
			label={m.reader_orp_colour()}
			resetLabel={m.reader_orp_colour_reset()}
			value={settings.orpColour}
			fallback="--color-red"
			sub
			onchange={(orpColour) => onchange({ orpColour })}
		/>
	{/if}
	{#if has("orpGuides")}
		<SwitchRow
			id="setting-orpGuides"
			label={m.reader_guides()}
			note={m.reader_guides_note()}
			checked={settings.orpGuides}
			onchange={(orpGuides) => onchange({ orpGuides })}
		/>
	{/if}
	{#if has("hidePunctuation")}
		<SwitchRow
			id="setting-hidePunctuation"
			label={m.reader_hide_punctuation()}
			note={m.reader_hide_punctuation_note()}
			checked={settings.hidePunctuation}
			onchange={(hidePunctuation) => onchange({ hidePunctuation })}
		/>
	{/if}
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

	.select {
		min-width: 0;
		min-height: 44px;
		padding-inline: var(--spacing-s-1);
		border-radius: var(--radius-control);
		font: inherit;
		font-size: 0.9375rem;
		font-weight: 750;
		cursor: pointer;
	}

	.select:disabled {
		border-color: var(--color-ink-3);
		color: var(--color-ink-3);
		cursor: default;
	}

	.note {
		grid-column: 1 / -1;
		margin: 0;
		max-width: 52ch;
	}
</style>
