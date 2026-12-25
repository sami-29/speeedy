import { browser } from "$app/env";
import { customTheme, type ThemeColours } from "./custom-theme.ts";
import {
	APPEARANCE_STORAGE_KEY,
	type Appearance,
	DARK_QUERY,
	DEFAULT_FAMILY,
	readChoice,
	resolveScheme,
	type Scheme,
	THEME_STORAGE_KEY,
	type ThemeFamily,
} from "./theme.ts";

export type ThemeDraft = {
	family: ThemeFamily;
	side: Scheme;
	picks: Record<Scheme, Partial<ThemeColours>>;
};

// The reader's theme and appearance, kept in localStorage (no cookie), and the system's
// light or dark setting, followed live. The root layout applies it to every page.
class ThemeState {
	chosenFamily = $state<ThemeFamily>(DEFAULT_FAMILY);
	chosenAppearance = $state<Appearance>("system");
	previewFamilyChoice = $state<ThemeFamily>();
	previewAppearanceChoice = $state<Appearance>();
	systemDark = $state(false);
	editor = $state<ThemeDraft>();

	startEditor() {
		this.editor ??= {
			family: this.family,
			side: this.scheme,
			picks: { light: {}, dark: {} },
		};
	}

	// A side stays exactly as in the stylesheet until its first edit.
	colours = $derived.by(() => {
		if (!this.editor || this.previewFamilyChoice) return;
		const picks = this.editor.picks[this.scheme];
		if (Object.keys(picks).length)
			return customTheme(this.family, this.scheme, picks);
	});

	/** The family on screen: the palette preview, editor, or saved choice. */
	get family(): ThemeFamily {
		return this.previewFamilyChoice ?? this.editor?.family ?? this.chosenFamily;
	}

	/** The appearance on screen: the palette preview, editor, or saved choice. */
	get appearance(): Appearance {
		return (
			this.previewAppearanceChoice ?? this.editor?.side ?? this.chosenAppearance
		);
	}

	scheme = $derived(resolveScheme(this.appearance, this.systemDark));

	constructor() {
		if (!browser) return;
		try {
			const choice = readChoice(
				localStorage.getItem(THEME_STORAGE_KEY),
				localStorage.getItem(APPEARANCE_STORAGE_KEY),
			);
			this.chosenFamily = choice.family;
			this.chosenAppearance = choice.appearance;
		} catch {
			// Storage can be blocked; the defaults stand.
		}
		const query = matchMedia(DARK_QUERY);
		this.systemDark = query.matches;
		query.addEventListener("change", (event) => {
			this.systemDark = event.matches;
		});
	}

	setFamily(family: ThemeFamily) {
		this.previewFamilyChoice = undefined;
		this.editor = undefined;
		this.chosenFamily = family;
		this.save();
	}

	setAppearance(appearance: Appearance) {
		this.previewAppearanceChoice = undefined;
		this.editor = undefined;
		this.chosenAppearance = appearance;
		this.save();
	}

	/** Show a family while the palette highlights it; nothing is saved. */
	previewFamily(family: ThemeFamily) {
		this.previewFamilyChoice = family;
	}

	/** Show an appearance while the palette highlights it; nothing is saved. */
	previewAppearance(appearance: Appearance) {
		this.previewAppearanceChoice = appearance;
	}

	/** Drop any live preview and show the saved choice again. */
	clearPreview() {
		this.previewFamilyChoice = undefined;
		this.previewAppearanceChoice = undefined;
	}

	// Both keys are written together, so an old "night" value never outlives a new choice.
	private save() {
		try {
			localStorage.setItem(THEME_STORAGE_KEY, this.chosenFamily);
			localStorage.setItem(APPEARANCE_STORAGE_KEY, this.chosenAppearance);
		} catch {
			// The choice still applies for this page.
		}
	}
}

export const theme = new ThemeState();
