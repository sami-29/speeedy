import type { ModeId } from "#lib/reader/modes.ts";
import type { Chapter } from "#lib/reader/navigation.ts";
import type { PresetSource } from "#lib/reader/presets.ts";
import type { ReaderSettings } from "#lib/reader/settings.ts";

/** The actions a reader with a Document open lends to the app-shell Command Palette. */
export type ReaderCommandBridge = {
	pause: () => void;
	settings: ReaderSettings;
	modeId: ModeId;
	modes: readonly { id: ModeId }[];
	chapters: readonly Chapter[];
	usesWpm: boolean;
	paused: boolean;
	canHighlight: boolean;
	hasSelection: boolean;
	applyPreset: (preset: PresetSource) => void;
	setSettings: (change: Partial<ReaderSettings>) => void;
	/** Show a setting for the highlighted command without saving or syncing it. */
	previewSettings: (change: Partial<ReaderSettings>) => void;
	/** Put back the settings a preview replaced. */
	cancelPreview: () => void;
	setWpm: (wpm: number) => void;
	selectMode: (id: ModeId) => void;
	/** The Voice button: RSVP to Listen's One-word view, or back to RSVP, paused. */
	switchVoice: () => void;
	highlightSentence: () => void;
	highlightSelection: () => void;
	jumpToChapter: (index: number) => void;
	jumpToPercent: (percent: number) => void;
};

class ReaderPaletteBridge {
	current = $state<ReaderCommandBridge | undefined>(undefined);
	private owner: symbol | undefined;

	set(owner: symbol, bridge: ReaderCommandBridge): void {
		this.owner = owner;
		this.current = bridge;
	}

	clear(owner: symbol): void {
		if (this.owner !== owner) return;
		this.owner = undefined;
		this.current = undefined;
	}
}

export const readerBridge = new ReaderPaletteBridge();
