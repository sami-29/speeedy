import {
	type CustomTheme,
	DELETED_THEME,
	isCustomTheme,
	isDeletedTheme,
	themeIdOf,
	themeKey,
} from "@speeedy/contracts/custom-theme";
import type { SettingEntry } from "@speeedy/sync";
import type { LibraryStore } from "./library/store.ts";
import {
	keepThemes,
	loadThemes,
	renumber,
	type SavedTheme,
} from "./saved-themes.ts";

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

/** Who a pass is for: the Account signed in, and whose an unrecorded theme becomes. */
type Whose = { account?: string; unrecordedOwner?: string };

/**
 * The themes this device shows once the Library's synced themes are laid over its own list:
 * a theme the Library holds takes the Library's version, one deleted there goes, and one only
 * the Library holds is added. `unrecorded` are on the list with no Library record yet, and
 * `renamed` the themes given a number to settle a clash, each with the time to record that at:
 * just after the change it renames, so a real edit made later still wins. Only clashes among
 * `whose.account`'s own themes are settled (security review of ticket 98, M1): a theme another
 * Account owns, or one kept on this device for nobody, keeps its name, and the screen numbers
 * it apart (`shownThemes`).
 */
export function withSyncedThemes(
	saved: readonly SavedTheme[],
	synced: Record<string, SettingEntry>,
	whose: Whose = {},
): {
	saved: SavedTheme[];
	unrecorded: SavedTheme[];
	renamed: { theme: SavedTheme; changedAt?: number }[];
} {
	const held = new Map<
		string,
		{ theme: SavedTheme; changedAt: number; mine: boolean }
	>();
	const deleted = new Set<string>();
	for (const [key, entry] of Object.entries(synced)) {
		const id = themeIdOf(key);
		if (id === undefined || !Object.hasOwn(synced, key)) continue;
		if (isDeletedTheme(entry.value)) deleted.add(id);
		else if (isCustomTheme(entry.value))
			held.set(id, {
				theme: { id, ...carried({ id, ...entry.value }) },
				changedAt: entry.changedAt,
				mine: entry.owner === whose.account && entry.localOnly !== true,
			});
	}
	const unrecorded: SavedTheme[] = [];
	const list: SavedTheme[] = [];
	for (const each of saved) {
		if (deleted.has(each.id)) continue;
		const record = held.get(each.id);
		if (record) list.push(record.theme);
		else {
			list.push(each);
			unrecorded.push(each);
		}
	}
	const here = new Set(saved.map((each) => each.id));
	for (const id of [...held.keys()].sort())
		if (!here.has(id)) list.push((held.get(id) as { theme: SavedTheme }).theme);

	const mine = (id: string) =>
		held.get(id)?.mine ?? whose.unrecordedOwner === whose.account;
	const names = renumber(list.filter((each) => mine(each.id)));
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
 * clash. On a device another Account has used, a theme with no record could be that Account's:
 * it is recorded for nobody, so the next pass asks before it goes up (security review of ticket
 * 98, M2). True when the list changed, so the page shows it.
 */
export async function takeSyncedThemes(
	storage: (Pick<Storage, "getItem"> & Pick<Storage, "setItem">) | undefined,
	store: Pick<
		LibraryStore,
		"settingsWithOwners" | "setSetting" | "reviseSetting"
	>,
): Promise<boolean> {
	if (!storage) return false;
	const { signedIn, accountsSeen, settings } = await store.settingsWithOwners();
	const account = signedIn ?? undefined;
	const shared = accountsSeen.some((each) => each !== signedIn);
	// Read the list only now, and write it back before anything else waits: a save made while
	// the Library was read is not lost.
	const { saved } = loadThemes(storage);
	const next = withSyncedThemes(saved, settings, {
		account,
		unrecordedOwner: shared ? undefined : account,
	});
	const changed = JSON.stringify(next.saved) !== JSON.stringify(saved);
	if (changed && !keepThemes(storage, next.saved).ok) return false;
	for (const theme of next.unrecorded) {
		if (next.renamed.some((each) => each.theme.id === theme.id)) continue;
		if (shared)
			await store.setSetting(themeKey(theme.id), carried(theme), {
				unowned: true,
			});
		else await recordTheme(store, theme);
	}
	for (const { theme, changedAt } of next.renamed) {
		if (changedAt === undefined) await recordTheme(store, theme);
		else
			await store.reviseSetting(themeKey(theme.id), carried(theme), changedAt);
	}
	return changed;
}

/**
 * The ids of themes another Account owns, so saving leaves them as they are: none signed out,
 * where every theme on the device is the reader's to change (security review of ticket 98, M1).
 */
export async function themesOwnedElsewhere(
	store: Pick<LibraryStore, "settingsWithOwners">,
): Promise<Set<string>> {
	const { signedIn, settings } = await store.settingsWithOwners();
	const ids = new Set<string>();
	if (signedIn === null) return ids;
	for (const [key, entry] of Object.entries(settings)) {
		const id = themeIdOf(key);
		if (
			id !== undefined &&
			entry.owner !== undefined &&
			entry.owner !== signedIn
		)
			ids.add(id);
	}
	return ids;
}
