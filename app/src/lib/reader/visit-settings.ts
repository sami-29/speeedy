import type { ModeId } from "./modes.ts";
import type { ReaderSettings } from "./settings.ts";
import { syncedChanges } from "./synced-settings.ts";
import { speedInUse } from "./text-speed.ts";
import {
	applyUrlHints,
	type UrlHintKey,
	type UrlHints,
	urlHintKeys,
} from "./url-hints.ts";

/**
 * One Visit's settings: the saved baseline (the Usual Speed among it), the active settings
 * (saved plus the Text Speed and any URL overrides), the settings keys still overridden by the
 * URL, the hinted Reading Mode, and the open text's Text Speed.
 */
export type VisitState = {
	saved: ReaderSettings;
	active: ReaderSettings;
	overridden: UrlHintKey[];
	mode?: ModeId;
	/** The open text's own speed, or null while it follows the Usual Speed (`saved.wpm`). */
	text: number | null;
};

/** Starts a Visit with `saved` as the baseline, the text's speed, and `hints` on top. */
export function beginVisit(
	saved: ReaderSettings,
	hints?: UrlHints,
	text: number | null = null,
): VisitState {
	const wpm = speedInUse({
		visit: hints?.settings.wpm,
		text,
		usual: saved.wpm,
	});
	return {
		saved: { ...saved },
		active: applyUrlHints({ ...saved, wpm }, hints),
		overridden: urlHintKeys(hints),
		mode: hints?.mode,
		text,
	};
}

/**
 * An explicit edit the reader makes. Only the edited keys reach the saved baseline; any
 * other URL overrides stay active, and an edited override key is promoted to saved. The speed
 * is the open text's own: it becomes the Text Speed and leaves the Usual Speed alone. A key
 * in `visitOnly` (a Lesson's speed) changes the active settings alone.
 */
export type VisitEdit = VisitState & {
	/** The synced settings the edit moved from the saved baseline, for Sync. */
	sync: [string, unknown][];
};

export function editVisit(
	state: VisitState,
	change: Partial<ReaderSettings>,
	visitOnly: readonly (keyof ReaderSettings)[] = [],
): VisitEdit {
	const edited = Object.keys(change).filter(
		(key) => (change as Record<string, unknown>)[key] !== undefined,
	) as (keyof ReaderSettings)[];
	const saved = { ...state.saved };
	const active = { ...state.active };
	let text = state.text;
	for (const key of edited) {
		(active as Record<string, unknown>)[key] = change[key];
		// A visit-only key is never written to the baseline, so nothing can save or sync it.
		if (visitOnly.includes(key)) continue;
		if (key === "wpm") text = change.wpm ?? text;
		else (saved as Record<string, unknown>)[key] = change[key];
	}
	const overridden = state.overridden.filter((key) => !edited.includes(key));
	return {
		saved,
		active,
		overridden,
		mode: state.mode,
		text,
		sync: syncedChanges(
			state.saved,
			Object.fromEntries(
				Object.entries(change).filter(
					([key]) =>
						key !== "wpm" && !visitOnly.includes(key as keyof ReaderSettings),
				),
			),
		),
	};
}

/**
 * Whether to offer "Use for new texts too": the speed in use is the open text's own, it is not
 * the Usual Speed, and no Share Link speed is on for the visit. A page Preset's speed is the
 * visit's, not the text's.
 */
export function offersUsualSpeed(state: VisitState): boolean {
	return (
		state.text !== null &&
		state.active.wpm === state.text &&
		!state.overridden.includes("wpm") &&
		state.active.wpm !== state.saved.wpm
	);
}

/** "Use for new texts too": the speed in use becomes the Usual Speed. Text Speeds stay. */
export function useForNewTexts(state: VisitState): VisitEdit {
	const wpm = state.active.wpm;
	return {
		...state,
		saved: { ...state.saved, wpm },
		sync: syncedChanges(state.saved, { wpm }),
	};
}

/**
 * "Reset all settings": every saved setting goes back to `defaults`, the Usual Speed with
 * them, and the open text follows the Usual Speed again. Other texts keep their speeds. A
 * visit-only speed (a Lesson's) is reset for the visit alone.
 */
export function resetSettings(
	state: VisitState,
	defaults: ReaderSettings,
	visitOnly: readonly (keyof ReaderSettings)[] = [],
): VisitEdit {
	const edit = editVisit(state, defaults, visitOnly);
	if (visitOnly.includes("wpm")) return edit;
	return {
		...edit,
		saved: { ...edit.saved, wpm: defaults.wpm },
		text: null,
		sync: syncedChanges(state.saved, defaults),
	};
}

/**
 * "Reset to yours": drops every URL override, restoring those keys from the saved
 * baseline, and the speed from the Text Speed. `restore` holds the patch to send to the
 * reading engine.
 */
export function resetVisit(state: VisitState): VisitState & {
	restore: Partial<ReaderSettings>;
} {
	const restore: Partial<ReaderSettings> = {};
	for (const key of state.overridden) {
		(restore as Record<string, unknown>)[key] =
			key === "wpm"
				? speedInUse({ text: state.text, usual: state.saved.wpm })
				: state.saved[key];
	}
	return {
		saved: state.saved,
		active: { ...state.active, ...restore },
		overridden: [],
		mode: undefined,
		text: state.text,
		restore,
	};
}
