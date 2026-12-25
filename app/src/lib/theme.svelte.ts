import { browser } from "$app/env";
import { deviceStorage } from "./device-storage.ts";
import type { LibraryStore } from "./library/store.ts";
import {
	chooseTheme,
	deleteTheme,
	readThemeChoice,
	type SavedTheme,
	saveTheme,
} from "./saved-themes.ts";
import { recordTheme, recordThemeDeleted } from "./synced-themes.ts";
import {
	APPEARANCE_STORAGE_KEY,
	type Appearance,
	DARK_QUERY,
	resolveScheme,
	type Scheme,
	THEME_STORAGE_KEY,
	type ThemeFamily,
} from "./theme.ts";
import { sideColours } from "./theme-paint.ts";

/**
 * Keeps a theme change in the Library too, so Sync carries it (ticket 98). Saving on the device
 * never waits on it or depends on it: with no Library here, the theme still saves.
 */
function recordForSync(record: (store: LibraryStore) => Promise<void>) {
	void import("./library/instance.ts")
		.then(({ library }) => record(library()))
		.catch(() => undefined);
}

export type ThemeDraft = Omit<SavedTheme, "id"> & { id?: string; side: Scheme };
export type ThemeChoice = ThemeFamily | SavedTheme;

class ThemeState {
	private storage = deviceStorage();
	private choice = $state.raw(readThemeChoice(this.storage));
	get saved() {
		return this.choice.saved;
	}
	get active() {
		return this.choice.active;
	}
	get chosenFamily() {
		return this.choice.family;
	}
	get chosenAppearance() {
		return this.choice.appearance;
	}
	previewFamilyChoice = $state.raw<ThemeChoice>();
	previewAppearanceChoice = $state<Appearance>();
	systemDark = $state(false);
	editor = $state<ThemeDraft>();

	startEditor(item?: SavedTheme) {
		this.editor = {
			id: item?.id,
			name: item?.name ?? "",
			family: item?.family ?? this.chosenFamily,
			side: this.scheme,
			picks: { light: { ...item?.picks.light }, dark: { ...item?.picks.dark } },
		};
	}

	saveEditor(draft: ThemeDraft) {
		const result = saveTheme(this.storage, draft);
		if (!result.ok) return result.reason;
		const saved = result.active;
		if (saved) recordForSync((store) => recordTheme(store, saved));
		this.choice = {
			...this.choice,
			saved: result.saved,
			active: result.active,
			family: draft.family,
		};
		this.editor = undefined;
	}

	remove(id: string) {
		const result = deleteTheme(this.storage, id);
		if (!result.ok) return false;
		recordForSync((store) => recordThemeDeleted(store, id));
		if (this.editor?.id === id) this.editor = undefined;
		this.choice = {
			...this.choice,
			saved: result.saved,
			active: result.active,
		};
		return true;
	}

	private shown = $derived(
		this.previewFamilyChoice ?? this.editor ?? this.active ?? this.chosenFamily,
	);

	get family(): ThemeFamily {
		return typeof this.shown === "string" ? this.shown : this.shown.family;
	}

	get appearance(): Appearance {
		return (
			this.previewAppearanceChoice ?? this.editor?.side ?? this.chosenAppearance
		);
	}

	scheme = $derived(resolveScheme(this.appearance, this.systemDark));
	colours = $derived(
		typeof this.shown === "string"
			? undefined
			: sideColours(this.shown, this.scheme),
	);

	constructor() {
		if (!browser) return;
		const query = matchMedia(DARK_QUERY);
		this.systemDark = query.matches;
		query.addEventListener("change", (event) => {
			this.systemDark = event.matches;
		});
	}

	/**
	 * Reads the saved themes again after Sync changed them. A theme in use that was deleted
	 * elsewhere gives way to its starting Theme; one being edited stays in the editor, and
	 * saving it says it was deleted.
	 */
	reload() {
		const { saved, active, family } = readThemeChoice(this.storage);
		this.choice = { ...this.choice, saved, active, family };
	}

	setFamily(choice: ThemeChoice) {
		this.clearPreview();
		this.editor = undefined;
		chooseTheme(this.storage, choice);
		this.choice = {
			...this.choice,
			family: typeof choice === "string" ? choice : choice.family,
			active: typeof choice === "string" ? undefined : choice,
		};
		this.persistAppearance();
	}

	setAppearance(appearance: Appearance) {
		this.clearPreview();
		this.editor = undefined;
		this.choice = { ...this.choice, appearance };
		this.persistAppearance();
	}

	previewFamily(choice: ThemeChoice) {
		this.previewFamilyChoice = choice;
	}

	previewAppearance(appearance: Appearance) {
		this.previewAppearanceChoice = appearance;
	}

	clearPreview() {
		this.previewFamilyChoice = undefined;
		this.previewAppearanceChoice = undefined;
	}

	// Both keys are written together, so an old "night" value never outlives a new choice.
	private persistAppearance() {
		try {
			this.storage?.setItem(THEME_STORAGE_KEY, this.chosenFamily);
			this.storage?.setItem(APPEARANCE_STORAGE_KEY, this.chosenAppearance);
		} catch {
			// The choice still applies for this page.
		}
	}
}

export const theme = new ThemeState();
