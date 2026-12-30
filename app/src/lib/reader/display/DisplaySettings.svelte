<script lang="ts">
import { resolveSettings } from "@speeedy/engine";
import { m } from "#lib/paraglide/messages.js";
import type { ModeId } from "../modes.ts";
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
	PIVOT_OFFSET_RANGE,
	TEXT_SIZE_RANGE,
	textStyle,
} from "./settings.ts";

let {
	modeId,
	settings,
	onchange,
	used,
}: {
	modeId: ModeId;
	settings: ReaderSettings;
	onchange: (change: Partial<ReaderSettings>) => void;
	/** The settings the open mode reads. Rows for the others are left out. */
	used: readonly string[];
} = $props();

const has = (id: keyof ReaderSettings) => used.includes(id);

// Whether these settings hold large words back while playing on this screen. The saved size
// stays as it is; the note by it says why words look smaller at speed.
let held = $state(false);
$effect(() => {
	if (modeId !== "rsvp" || !has("textSize")) {
		held = false;
		return;
	}
	const root = document.documentElement;
	const pace = resolveSettings(engineSettings(settings));
	const { textSize, peripheral } = settings;
	const scale = textStyle(settings)["--word-scale"];
	const measure = () => {
		const style = getComputedStyle(root);
		held = heldNow(pace, {
			width: window.innerWidth,
			rootPx: Number.parseFloat(style.fontSize),
			wordScale: Number(scale ?? style.getPropertyValue("--word-scale")),
			textSize,
			peripheral,
		});
	};
	measure();
	const observer = new MutationObserver(measure);
	observer.observe(root, { attributeFilter: ["data-theme", "style"] });
	window.addEventListener("resize", measure);
	return () => {
		observer.disconnect();
		window.removeEventListener("resize", measure);
	};
});
const fontName = (family: FontFamily) =>
	family === "theme" ? m.reader_font_theme() : FONT_NAMES[family];
</script>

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
