import {
	type CustomTheme,
	cleanThemeName,
	isCustomTheme,
	isThemeId,
	MAX_THEME_NAME,
	themeNameKey,
} from "@speeedy/contracts/custom-theme";
import { isRecord, readJson } from "./device-storage.ts";
import {
	APPEARANCE_STORAGE_KEY,
	readChoice,
	THEME_STORAGE_KEY,
	type ThemeFamily,
} from "./theme.ts";

/** A Custom Theme as this device keeps it: the theme Sync carries, and its id. */
export type SavedTheme = CustomTheme & { id: string };

export { MAX_THEME_NAME };
/**
 * Themes a reader can save. More can arrive from other devices (ticket 98): all are kept, and
 * a new one saves only once the reader is under the limit again.
 */
export const MAX_THEMES = 20;
export const THEMES_KEY = "speeedy.customThemes";
type Store = Pick<Storage, "getItem" | "setItem"> | undefined;

/**
 * What a Plus check lets the reader do: `true` has it, `false` does not (or it ended), `null`
 * could not be checked, `undefined` is still being checked. `allowed` covers saving and editing
 * alike; switching to a saved theme and deleting one never depend on it. The check is a
 * courtesy in the app, not a security boundary: saving touches no server.
 */
export function themeAccess(plus: boolean | null | undefined) {
	return {
		allowed: plus === true,
		note: plus === false ? "upgrade" : plus === null ? "connect" : undefined,
	} as const;
}

/** One check for the device and the Worker: anything else in the list is dropped as damaged. */
function validTheme(item: unknown): item is SavedTheme {
	if (!isRecord(item)) return false;
	const { id, ...theme } = item;
	return isThemeId(id) && isCustomTheme(theme);
}

/** Two names are taken by each other when they match apart from case and composition. */
export const sameName = (a: string, b: string) =>
	themeNameKey(a) === themeNameKey(b);

/** `name` with ` n` added, cut so the whole stays within the limit. */
function numbered(name: string, n: number): string {
	const suffix = ` ${n}`;
	let base = "";
	for (const char of name) {
		if (base.length + char.length > MAX_THEME_NAME - suffix.length) break;
		base += char;
	}
	return `${base.trimEnd()}${suffix}`;
}

/**
 * Two themes with the same name are both kept: in each clash the theme with the smallest id
 * keeps the name, and each other one gets the lowest number not taken. It depends only on the
 * themes, not on their order, so two devices that hold the same themes settle a clash the same
 * way, and once no names clash it renames nothing.
 */
export function renumber(themes: readonly SavedTheme[]): Map<string, string> {
	const taken = new Set(themes.map((each) => themeNameKey(each.name)));
	const clashes = new Map<string, SavedTheme[]>();
	for (const each of themes) {
		const key = themeNameKey(each.name);
		clashes.set(key, [...(clashes.get(key) ?? []), each]);
	}
	const renamed = new Map<string, string>();
	const keys = [...clashes.keys()].sort();
	for (const key of keys) {
		const group = (clashes.get(key) ?? []).sort((a, b) =>
			a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
		);
		for (const each of group.slice(1)) {
			let n = 2;
			while (taken.has(themeNameKey(numbered(each.name, n)))) n++;
			const name = numbered(each.name, n);
			taken.add(themeNameKey(name));
			renamed.set(each.id, name);
		}
	}
	return renamed;
}

/**
 * The themes as the menus name them. Names clash only within one Account's themes, so on a
 * device two Accounts use, two themes can share a name: the screen numbers them apart, and
 * nothing is written (security review of ticket 98, M1).
 */
export function shownThemes(saved: readonly SavedTheme[]): SavedTheme[] {
	const names = renumber(saved);
	return saved.map((each) => {
		const name = names.get(each.id);
		return name === undefined ? each : { ...each, name };
	});
}

export function loadThemes(storage: Store) {
	const data = readJson(storage, THEMES_KEY);
	const saved: SavedTheme[] = [];
	if (!isRecord(data) || !Array.isArray(data.saved))
		return { saved, active: undefined };
	for (const item of data.saved) {
		if (validTheme(item) && !saved.some((entry) => entry.id === item.id))
			saved.push(item);
	}
	return { saved, active: saved.find((item) => item.id === data.activeId) };
}

export function readThemeChoice(storage: Store) {
	const themes = loadThemes(storage);
	try {
		const choice = readChoice(
			storage?.getItem(THEME_STORAGE_KEY) ?? null,
			storage?.getItem(APPEARANCE_STORAGE_KEY) ?? null,
		);
		return {
			...themes,
			...choice,
			family: themes.active?.family ?? choice.family,
		};
	} catch {
		// Storage can be blocked; the defaults stand.
		return { ...themes, ...readChoice(null, null) };
	}
}

function store(storage: Store, saved: SavedTheme[], active?: SavedTheme) {
	if (!storage) return { ok: false, reason: "storage" } as const;
	try {
		storage.setItem(
			THEMES_KEY,
			JSON.stringify({ saved, activeId: active?.id }),
		);
		return { ok: true, saved, active } as const;
	} catch {
		return { ok: false, reason: "storage" } as const;
	}
}

/**
 * Saves a new theme, or an edit of one. `elsewhere`: the ids of themes another Account owns
 * (security review of ticket 98, M1). Their names are not taken, and an edit of one saves as a
 * new theme, leaving theirs as it was.
 */
export function saveTheme(
	storage: Store,
	edit: Omit<SavedTheme, "id"> & { id?: string },
	elsewhere: ReadonlySet<string> = new Set(),
) {
	const { id: editing, ...fields } = edit;
	const draft: Omit<SavedTheme, "id"> & { id?: string } =
		editing === undefined || elsewhere.has(editing)
			? fields
			: { ...fields, id: editing };
	const { saved } = loadThemes(storage);
	const name = cleanThemeName(draft.name);
	if (!name) return { ok: false, reason: "blank" } as const;
	if (
		saved.some(
			(item) =>
				item.id !== draft.id &&
				!elsewhere.has(item.id) &&
				sameName(item.name, name),
		)
	)
		return { ok: false, reason: "taken" } as const;
	if (!draft.id && saved.length >= MAX_THEMES)
		return { ok: false, reason: "full" } as const;
	const item = {
		id: draft.id ?? crypto.randomUUID(),
		name,
		family: draft.family,
		picks: draft.picks,
	};
	const index = saved.findIndex((entry) => entry.id === item.id);
	if (draft.id && index < 0) return { ok: false, reason: "missing" } as const;
	const result = store(
		storage,
		index < 0 ? [...saved, item] : saved.with(index, item),
		item,
	);
	if (result.ok) rememberFamily(storage, item.family);
	return result;
}

// Keep the starting family even if the saved list is later damaged or deleted.
function rememberFamily(storage: Store, family: ThemeFamily) {
	try {
		storage?.setItem(THEME_STORAGE_KEY, family);
	} catch {
		// Blocked storage still lets the reader switch for this visit.
	}
}

/**
 * Puts a Theme, or a saved theme, in use, and gives back the one put in use: a saved theme as
 * the list holds it. Undefined, and nothing changes, for a saved theme the list no longer holds,
 * as when another tab deleted it.
 */
export function chooseTheme(
	storage: Store,
	choice: ThemeFamily | SavedTheme,
): ThemeFamily | SavedTheme | undefined {
	const { saved, active } = loadThemes(storage);
	const selected =
		typeof choice === "string"
			? undefined
			: saved.find((item) => item.id === choice.id);
	if (typeof choice !== "string" && !selected) return undefined;
	if (selected || active) store(storage, saved, selected);
	const chosen = selected ?? (choice as ThemeFamily);
	rememberFamily(storage, typeof chosen === "string" ? chosen : chosen.family);
	return chosen;
}

/**
 * Replaces the list with what Sync settled on. The theme in use stays in use while it is still
 * there; deleted elsewhere, the device goes back to its starting Theme.
 */
export function keepThemes(storage: Store, saved: SavedTheme[]) {
	const { active } = loadThemes(storage);
	return store(
		storage,
		saved,
		saved.find((item) => item.id === active?.id),
	);
}

export function deleteTheme(storage: Store, id: string) {
	const { saved, active } = loadThemes(storage);
	return store(
		storage,
		saved.filter((item) => item.id !== id),
		active?.id === id ? undefined : active,
	);
}
