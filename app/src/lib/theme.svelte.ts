import { browser } from "$app/env";
import { deviceStorage } from "./device-storage.ts";
import type { LibraryStore } from "./library/store.ts";
import {
	chooseTheme,
	deleteTheme,
	readThemeChoice,
	type SavedTheme,
	saveTheme,
	shownThemes,
	THEMES_KEY,
} from "./saved-themes.ts";
import {
	recordTheme,
	recordThemeDeleted,
	themesOwnedElsewhere,
} from "./synced-themes.ts";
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

// The reader's Theme, saved Custom Themes and appearance, kept in localStorage (no cookie), and
// the system's light or dark setting, followed live. The root layout applies it to every page.
class ThemeState {
	private storage = deviceStorage();
	private choice = $state.raw(readThemeChoice(this.storage));
	get saved() {
		return this.choice.saved;
	}
	/** The saved themes as the menus name them: two that share a name are numbered apart. */
	listed = $derived(shownThemes(this.choice.saved));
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
	/** One more each time the editor opens, so a new opening starts the panel afresh. */
	editorOpenings = $state(0);

	startEditor(item?: SavedTheme) {
		// The list's own copy: a menu may show the theme under a number it does not hold.
		const held = item && this.saved.find((each) => each.id === item.id);
		this.clearPreview();
		this.editorOpenings++;
		this.editor = {
			id: held?.id,
			name: held?.name ?? "",
			family: held?.family ?? this.chosenFamily,
			side: this.scheme,
			picks: { light: { ...held?.picks.light }, dark: { ...held?.picks.dark } },
		};
	}

	/**
	 * Saves the draft. `elsewhere`: the themes another Account owns, which an edit leaves alone.
	 * A theme deleted while it was edited, here, in another tab or on another device, stays
	 * deleted: the draft keeps its name and colours and loses its id, so the next Save makes a
	 * new theme of them.
	 */
	saveEditor(draft: ThemeDraft, elsewhere?: ReadonlySet<string>) {
		const result = saveTheme(this.storage, draft, elsewhere);
		if (!result.ok) {
			if (result.reason === "missing") draft.id = undefined;
			return result.reason;
		}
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

	/** The themes another Account owns on this device; none when the Library cannot say. */
	async ownedElsewhere(): Promise<ReadonlySet<string>> {
		try {
			const { library } = await import("./library/instance.ts");
			return await themesOwnedElsewhere(library());
		} catch {
			return new Set();
		}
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

	/**
	 * What is on screen: while the editor is open, its draft, which the palette's highlights
	 * never cover; else a highlight in the palette, then the saved theme in use, then the Theme.
	 */
	private shown = $derived(
		this.editor ?? this.previewFamilyChoice ?? this.active ?? this.chosenFamily,
	);

	/** The Theme on screen, or the one the theme on screen starts from. */
	get family(): ThemeFamily {
		return typeof this.shown === "string" ? this.shown : this.shown.family;
	}

	/** The appearance on screen: the editor's side, else a palette preview, else the choice. */
	get appearance(): Appearance {
		return (
			this.editor?.side ?? this.previewAppearanceChoice ?? this.chosenAppearance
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
		// Another tab saved, deleted or chose a theme (`null`: it cleared storage).
		window.addEventListener("storage", (event) => {
			if (
				event.key === null ||
				event.key === THEMES_KEY ||
				event.key === THEME_STORAGE_KEY
			)
				this.reload();
		});
	}

	/**
	 * Reads the saved themes again after Sync or another tab changed them. A theme in use that
	 * was deleted elsewhere gives way to its starting Theme; one being edited stays in the
	 * editor, and saving it makes a new theme.
	 */
	reload() {
		const { saved, active, family } = readThemeChoice(this.storage);
		this.choice = { ...this.choice, saved, active, family };
	}

	/** Puts a Theme or saved theme in use. An open editor closes first, as Cancel closes it. */
	setFamily(choice: ThemeChoice) {
		this.clearPreview();
		this.editor = undefined;
		const chosen = chooseTheme(this.storage, choice);
		// Deleted in another tab since this menu was drawn: nothing changes but the list.
		if (chosen === undefined) return this.reload();
		this.choice = {
			...this.choice,
			family: typeof chosen === "string" ? chosen : chosen.family,
			active: typeof chosen === "string" ? undefined : chosen,
		};
		this.persistChoice();
	}

	/** Sets light, dark or Match system. An open editor closes first, as Cancel closes it. */
	setAppearance(appearance: Appearance) {
		this.clearPreview();
		this.editor = undefined;
		this.choice = { ...this.choice, appearance };
		this.persistChoice();
	}

	/** Show a Theme while the palette highlights it; nothing is saved. Not while editing. */
	previewFamily(choice: ThemeChoice) {
		if (this.editor) return;
		this.previewFamilyChoice = choice;
	}

	/** Show an appearance while the palette highlights it; nothing is saved. Not while editing. */
	previewAppearance(appearance: Appearance) {
		if (this.editor) return;
		this.previewAppearanceChoice = appearance;
	}

	/** Drop any live preview and show the saved choice again. */
	clearPreview() {
		this.previewFamilyChoice = undefined;
		this.previewAppearanceChoice = undefined;
	}

	// Both keys are written together, so an old "night" value never outlives a new choice.
	private persistChoice() {
		try {
			this.storage?.setItem(THEME_STORAGE_KEY, this.chosenFamily);
			this.storage?.setItem(APPEARANCE_STORAGE_KEY, this.chosenAppearance);
		} catch {
			// The choice still applies for this page.
		}
	}
}

export const theme = new ThemeState();
