import {
	isSettingValue,
	type SettingEntry,
	SYNCED_SETTINGS,
} from "@speeedy/sync";
import type { LibraryStore } from "../library/store.ts";
import {
	loadReaderSettings,
	readerSettingsFrom,
	saveReaderSettings,
} from "./prefs.ts";
import { DEFAULT_READER_SETTINGS, type ReaderSettings } from "./settings.ts";

// The reading preferences Sync carries (ticket 49: speed, words per flash, pacing, the
// display aids, the rewind step). The reader keeps every setting on this device; each synced
// one the reader changes is also a Library setting with its own change time, which Sync
// merges key by key, and what Sync brings back is laid over the device's settings.

/** The reader settings that sync. */
const SYNCED_KEYS = SYNCED_SETTINGS.filter(
	(key) => key in DEFAULT_READER_SETTINGS,
) as (keyof ReaderSettings)[];

/** The synced settings `change` moves away from `before`, as Library settings to write. */
export function syncedChanges(
	before: ReaderSettings,
	change: Partial<ReaderSettings>,
): [string, unknown][] {
	return SYNCED_KEYS.filter(
		(key) => Object.hasOwn(change, key) && change[key] !== before[key],
	).map((key) => [key, change[key]]);
}

/** `settings` with the synced values the Library holds, each held to its range. */
export function withSyncedSettings(
	settings: ReaderSettings,
	synced: Record<string, SettingEntry>,
): ReaderSettings {
	const values: Record<string, unknown> = { ...settings };
	for (const key of SYNCED_KEYS) {
		const entry = Object.hasOwn(synced, key) ? synced[key] : undefined;
		if (entry && isSettingValue(key, entry.value)) values[key] = entry.value;
	}
	return readerSettingsFrom(values);
}

/** Keeps synced setting changes in the Library, so Sync sends them. */
export async function recordSyncedChanges(
	store: Pick<LibraryStore, "setSetting">,
	changes: readonly [string, unknown][],
): Promise<void> {
	for (const [key, value] of changes) await store.setSetting(key, value);
}

/** Keeps the reader's change to a synced setting in the Library, so Sync sends it. */
export async function recordReaderSettings(
	store: Pick<LibraryStore, "setSetting">,
	before: ReaderSettings,
	change: Partial<ReaderSettings>,
): Promise<void> {
	await recordSyncedChanges(store, syncedChanges(before, change));
}

/**
 * Lays the synced settings the Library holds over the ones kept on this device, after Sync
 * brought some. True when any changed.
 */
export async function takeSyncedSettings(
	storage: (Pick<Storage, "getItem"> & Pick<Storage, "setItem">) | undefined,
	store: Pick<LibraryStore, "settings">,
): Promise<boolean> {
	const kept = loadReaderSettings(storage);
	const next = withSyncedSettings(kept, await store.settings());
	if (SYNCED_KEYS.every((key) => next[key] === kept[key])) return false;
	saveReaderSettings(storage, next);
	return true;
}
