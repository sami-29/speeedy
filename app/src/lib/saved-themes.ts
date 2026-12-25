import { HEX } from "./colour.ts";
import type { ThemeColours } from "./custom-theme.ts";
import { isRecord, readJson } from "./device-storage.ts";
import {
	APPEARANCE_STORAGE_KEY,
	readChoice,
	type Scheme,
	THEME_FAMILIES,
	THEME_STORAGE_KEY,
	type ThemeFamily,
} from "./theme.ts";

export type SavedTheme = {
	id: string;
	name: string;
	family: ThemeFamily;
	picks: Record<Scheme, Partial<ThemeColours>>;
};

export const MAX_THEME_NAME = 40;
export const MAX_THEMES = 20;
export const THEMES_KEY = "speeedy.customThemes";
type Store = Pick<Storage, "getItem" | "setItem"> | undefined;

/**
 * What a Plus check lets the reader do: `true` has it, `false` does not (or it ended), `null`
 * could not be checked, `undefined` is still being checked. Switching to a saved theme and
 * deleting one never depend on it, so they are not here. The check is a courtesy in the app,
 * not a security boundary: saving touches no server.
 */
export function themeAccess(plus: boolean | null | undefined) {
	return {
		save: plus === true,
		edit: plus === true,
		note: plus === false ? "upgrade" : plus === null ? "connect" : undefined,
	} as const;
}

function validSide(side: unknown) {
	return (
		isRecord(side) &&
		Object.entries(side).every(
			([key, value]) =>
				["paper", "ink", "accent", "red"].includes(key) &&
				typeof value === "string" &&
				HEX.test(value),
		)
	);
}

function validTheme(item: unknown): item is SavedTheme {
	return (
		isRecord(item) &&
		typeof item.id === "string" &&
		!!item.id.trim() &&
		typeof item.name === "string" &&
		!!item.name &&
		item.name === item.name.trim() &&
		item.name.length <= MAX_THEME_NAME &&
		THEME_FAMILIES.some((family) => item.family === family) &&
		isRecord(item.picks) &&
		validSide(item.picks.light) &&
		validSide(item.picks.dark)
	);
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

export function saveTheme(
	storage: Store,
	draft: Omit<SavedTheme, "id"> & { id?: string },
) {
	const { saved } = loadThemes(storage);
	const name = draft.name.trim().slice(0, MAX_THEME_NAME).trimEnd();
	if (!name) return { ok: false, reason: "blank" } as const;
	if (
		saved.some(
			(item) =>
				item.id !== draft.id &&
				item.name.localeCompare(name, undefined, { sensitivity: "accent" }) ===
					0,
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

export function chooseTheme(storage: Store, choice: ThemeFamily | SavedTheme) {
	const { saved, active } = loadThemes(storage);
	const selected = typeof choice === "string" ? undefined : choice;
	if (selected || active) store(storage, saved, selected);
	rememberFamily(storage, typeof choice === "string" ? choice : choice.family);
}

export function deleteTheme(storage: Store, id: string) {
	const { saved, active } = loadThemes(storage);
	return store(
		storage,
		saved.filter((item) => item.id !== id),
		active?.id === id ? undefined : active,
	);
}
