import type { ModeId } from "./modes.ts";
import type { ReaderSettings } from "./settings.ts";
import { syncedChanges } from "./synced-settings.ts";
import {
	applyUrlHints,
	type UrlHintKey,
	type UrlHints,
	urlHintKeys,
} from "./url-hints.ts";

/**
 * One Visit's settings: the saved baseline, the active settings (saved plus any URL
 * overrides), the settings keys still overridden by the URL, and the hinted Reading Mode.
 */
export type VisitState = {
	saved: ReaderSettings;
	active: ReaderSettings;
	overridden: UrlHintKey[];
	mode?: ModeId;
};

/** Starts a Visit with `saved` as the baseline and `hints` applied on top. */
export function beginVisit(
	saved: ReaderSettings,
	hints?: UrlHints,
	active?: ReaderSettings,
): VisitState {
	return {
		saved: { ...saved },
		active: active ? { ...active } : applyUrlHints(saved, hints),
		overridden: urlHintKeys(hints),
		mode: hints?.mode,
	};
}

/**
 * An explicit edit the reader makes. Only the edited keys reach the saved baseline; any
 * other URL overrides stay active, and an edited override key is promoted to saved. A key in
 * `visitOnly` (Lesson 5's speed) changes the active settings alone.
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
	for (const key of edited) {
		// A visit-only key is never written to the baseline, so nothing can save or sync it.
		if (!visitOnly.includes(key))
			(saved as Record<string, unknown>)[key] = change[key];
		(active as Record<string, unknown>)[key] = change[key];
	}
	const overridden = state.overridden.filter((key) => !edited.includes(key));
	return {
		saved,
		active,
		overridden,
		mode: state.mode,
		sync: syncedChanges(
			state.saved,
			Object.fromEntries(
				Object.entries(change).filter(
					([key]) => !visitOnly.includes(key as keyof ReaderSettings),
				),
			),
		),
	};
}

/**
 * "Reset to yours": drops every URL override, restoring those keys from the saved
 * baseline. `restore` holds the patch to send to the reading engine.
 */
export function resetVisit(state: VisitState): VisitState & {
	restore: Partial<ReaderSettings>;
} {
	const restore: Partial<ReaderSettings> = {};
	for (const key of state.overridden) {
		(restore as Record<string, unknown>)[key] = state.saved[key];
	}
	return {
		saved: state.saved,
		active: { ...state.active, ...restore },
		overridden: [],
		mode: undefined,
		restore,
	};
}
