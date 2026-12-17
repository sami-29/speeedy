import { isServerVoiceId } from "@speeedy/contracts";
import { isSettingValue, type SettingEntry } from "@speeedy/sync";
import type { LibraryStore } from "../../library/store.ts";
import { clampRate, type ListenPrefs, loadPrefs, savePrefs } from "./prefs.ts";

// Listen's part of the reading preferences that sync (ticket 49, issue 56): the voice speed
// and the Server Voice, by id. Server Voices speak English, so the synced voice is the English
// one. The Device or browser voice the reader chose stays on this device: only a known Server
// Voice id is ever written to the Library's synced settings, and the Worker refuses any other.

const SERVER_PREFIX = "speeedy:server/";

/** The Server Voice id behind a voice URI, or null for a Device or browser voice. */
function serverVoiceId(uri: string | undefined): string | null {
	if (uri === undefined || !uri.startsWith(SERVER_PREFIX)) return null;
	const id = uri.slice(SERVER_PREFIX.length);
	return isServerVoiceId(id) ? id : null;
}

/** The synced settings `after` moves away from `before`, as Library settings to write. */
export function listenChanges(
	before: ListenPrefs,
	after: ListenPrefs,
): [string, unknown][] {
	const changes: [string, unknown][] = [];
	if (after.rate !== before.rate) changes.push(["voiceRate", after.rate]);
	const chosen = serverVoiceId(after.voices.en);
	if (chosen !== null && after.voices.en !== before.voices.en)
		changes.push(["serverVoice", chosen]);
	return changes;
}

/** `prefs` with what Sync brought: the speed, and a Server Voice chosen later elsewhere. */
export function withSyncedListen(
	prefs: ListenPrefs,
	synced: Record<string, SettingEntry>,
): ListenPrefs {
	let next = prefs;
	const rate = Object.hasOwn(synced, "voiceRate")
		? synced.voiceRate
		: undefined;
	if (rate && isSettingValue("voiceRate", rate.value)) {
		const value = clampRate(rate.value as number);
		if (value !== next.rate) next = { ...next, rate: value };
	}
	const voice = Object.hasOwn(synced, "serverVoice")
		? synced.serverVoice
		: undefined;
	if (
		voice &&
		isSettingValue("serverVoice", voice.value) &&
		voice.changedAt > (next.englishChosenAt ?? 0)
	)
		next = {
			...next,
			voices: { ...next.voices, en: `${SERVER_PREFIX}${voice.value}` },
			englishChosenAt: voice.changedAt,
		};
	return next;
}

/** Keeps the reader's change to a synced Listen preference in the Library, so Sync sends it. */
export async function recordListenPrefs(
	store: Pick<LibraryStore, "setSetting">,
	before: ListenPrefs,
	after: ListenPrefs,
): Promise<void> {
	for (const [key, value] of listenChanges(before, after))
		await store.setSetting(key, value);
}

/**
 * Lays the synced Listen preferences the Library holds over the ones kept on this device,
 * after Sync brought some. True when any changed.
 */
export async function takeSyncedListen(
	storage: (Pick<Storage, "getItem"> & Pick<Storage, "setItem">) | undefined,
	store: Pick<LibraryStore, "settings">,
): Promise<boolean> {
	const kept = loadPrefs(storage);
	const next = withSyncedListen(kept, await store.settings());
	if (next === kept) return false;
	savePrefs(storage, next);
	return true;
}
