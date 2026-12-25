import {
	type CustomTheme,
	DELETED_THEME,
	isCustomTheme,
	isDeletedTheme,
	MAX_THEME_NAME,
	themeIdOf,
	themeKey,
	themeNameKey,
} from "@speeedy/contracts/custom-theme";
import type { SettingEntry } from "@speeedy/sync";
import type { LibraryStore } from "./library/store.ts";
import { keepThemes, loadThemes, type SavedTheme } from "./saved-themes.ts";

// Custom Themes on every device (ticket 98). The device's own list (saved-themes.ts) is what
// the app and first paint read, and it works with Sync off, signed out and offline. Each save
// and delete is also a Library setting, `customTheme:<id>`, which Sync merges theme by theme
// like any synced setting: the later change wins, and a delete is final. After each pass, what
// the Library holds is laid over the list. Which theme is in use, and light or dark, stay here.

type Recorder = Pick<LibraryStore, "setSetting">;

/** What Sync carries of a theme: plain data only, so the shared check holds for it. */
const carried = ({ name, family, picks }: SavedTheme): CustomTheme =>
	JSON.parse(JSON.stringify({ name, family, picks }));

/** Keeps a saved or edited theme in the Library, so Sync sends it. */
export function recordTheme(store: Recorder, theme: SavedTheme): Promise<void> {
	return store.setSetting(themeKey(theme.id), carried(theme));
}

/** Keeps a theme's delete in the Library, so it reaches every device and stays. */
export function recordThemeDeleted(store: Recorder, id: string): Promise<void> {
	return store.setSetting(themeKey(id), { ...DELETED_THEME });
}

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
function renumber(themes: readonly SavedTheme[]): Map<string, string> {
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
 * The themes this device shows once the Library's synced themes are laid over its own list:
 * a theme the Library holds takes the Library's version, one deleted there goes, and one only
 * the Library holds is added. `unrecorded` are on the list with no Library record yet, and
 * `renamed` the themes given a number to settle a clash, each with the time to record that at:
 * just after the change it renames, so a real edit made later still wins.
 */
export function withSyncedThemes(
	saved: readonly SavedTheme[],
	synced: Record<string, SettingEntry>,
): {
	saved: SavedTheme[];
	unrecorded: SavedTheme[];
	renamed: { theme: SavedTheme; changedAt?: number }[];
} {
	const held = new Map<string, { theme: SavedTheme; changedAt: number }>();
	const deleted = new Set<string>();
	for (const [key, entry] of Object.entries(synced)) {
		const id = themeIdOf(key);
		if (id === undefined || !Object.hasOwn(synced, key)) continue;
		if (isDeletedTheme(entry.value)) deleted.add(id);
		else if (isCustomTheme(entry.value))
			held.set(id, {
				theme: { id, ...carried({ id, ...entry.value }) },
				changedAt: entry.changedAt,
			});
	}
	const unrecorded: SavedTheme[] = [];
	const list: SavedTheme[] = [];
	for (const each of saved) {
		if (deleted.has(each.id)) continue;
		const synced = held.get(each.id);
		if (synced) list.push(synced.theme);
		else {
			list.push(each);
			unrecorded.push(each);
		}
	}
	const here = new Set(saved.map((each) => each.id));
	for (const id of [...held.keys()].sort())
		if (!here.has(id)) list.push((held.get(id) as { theme: SavedTheme }).theme);

	const names = renumber(list);
	const renamed: { theme: SavedTheme; changedAt?: number }[] = [];
	const next = list.map((each) => {
		const name = names.get(each.id);
		if (name === undefined) return each;
		const theme = { ...each, name };
		const at = held.get(each.id)?.changedAt;
		renamed.push(at === undefined ? { theme } : { theme, changedAt: at + 1 });
		return theme;
	});
	return { saved: next, unrecorded, renamed };
}

/**
 * Lays the Library's synced themes over the device's list after a Sync pass, and records what
 * the Library is missing: themes saved before it knew of them, and renames that settle a
 * clash. True when the list changed, so the page shows it.
 */
export async function takeSyncedThemes(
	storage: (Pick<Storage, "getItem"> & Pick<Storage, "setItem">) | undefined,
	store: Pick<LibraryStore, "settings" | "setSetting" | "reviseSetting">,
): Promise<boolean> {
	if (!storage) return false;
	const synced = await store.settings();
	// Read the list only now, and write it back before anything else waits: a save made while
	// the Library was read is not lost.
	const { saved } = loadThemes(storage);
	const next = withSyncedThemes(saved, synced);
	const changed = JSON.stringify(next.saved) !== JSON.stringify(saved);
	if (changed && !keepThemes(storage, next.saved).ok) return false;
	for (const theme of next.unrecorded) {
		if (!next.renamed.some((each) => each.theme.id === theme.id))
			await recordTheme(store, theme);
	}
	for (const { theme, changedAt } of next.renamed) {
		if (changedAt === undefined) await recordTheme(store, theme);
		else
			await store.reviseSetting(themeKey(theme.id), carried(theme), changedAt);
	}
	return changed;
}
