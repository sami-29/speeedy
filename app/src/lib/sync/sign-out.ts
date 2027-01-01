import { type ServerState, syncedCopies } from "@speeedy/sync";
import { createLibraryPort } from "../library/port.ts";
import type { LibraryStore } from "../library/store.ts";
import { isSyncFailure, pullAll } from "./transport.ts";

// Sign-out's "Also remove my synced Library from this device" (tickets 49, 56). What the
// account holds exactly as this device does goes from this device only (no remote wipe);
// everything else stays: documents kept on this device only, another reader's, what was made
// signed out, and the Account's changes the account has not got yet, which are counted so the
// reader is told. The voice's saved audio goes too (ticket 122): it is that Library's text as
// sound, and one cache serves every document, so all of it clears.

export type RemovedLibrary = {
	/** Documents removed from this device. */
	removed: number;
	/** The Account's changes the account has not got yet: they stay on this device. */
	unsynced: number;
};

type Store = Pick<
	LibraryStore,
	| "syncRecords"
	| "applySync"
	| "receiveDocument"
	| "markNewerFormat"
	| "load"
	| "list"
	| "get"
	| "removeSynced"
	| "beginSignOut"
	| "endSignOut"
>;

/**
 * Removes the signed-in Account's synced Library from this device. Call it while still signed
 * in, after a last pass, with the `server` state that pass ended on: what is safe to take. With
 * none (First sync still asks, say) it reads the account. `unreachable`: the account could not
 * be read (offline, or the session is another Account's), and nothing was removed.
 * `audio_stuck`: this device's saved voice audio could not be cleared (`clearVoiceAudio`
 * rejected), and nothing was removed.
 */
export async function removeSyncedLibrary({
	store,
	fetcher = fetch,
	account,
	server,
	clearVoiceAudio,
}: {
	store: Store;
	fetcher?: typeof fetch;
	account: string;
	server?: ServerState;
	/** Empties the voice's saved audio. Rejects when it cannot be sure it is gone. */
	clearVoiceAudio: () => Promise<void>;
}): Promise<RemovedLibrary | "unreachable" | "audio_stuck"> {
	let held = server;
	if (held === undefined) {
		const pulled = await pullAll(fetcher, null);
		if (isSyncFailure(pulled) || pulled.account !== account)
			return "unreachable";
		held = pulled;
	}
	// First, so a failure leaves everything as it was and the reader can try again.
	try {
		await clearVoiceAudio();
	} catch {
		return "audio_stuck";
	}
	// From here until the session ends, no tab's Sync lists any of it again.
	await store.beginSignOut();
	try {
		return await remove(store, account, held);
	} catch (error) {
		await store.endSignOut();
		throw error;
	}
}

async function remove(
	store: Store,
	account: string,
	server: ServerState,
): Promise<RemovedLibrary> {
	const device = await createLibraryPort(store).readDevice(server.generation);
	const copies = syncedCopies({ account, device, server });
	const picked = new Set(copies.documents);
	const pickedSessions = new Set(copies.sessions);
	const removed = await store.removeSynced(account, {
		documents: device.documents.filter((each) => picked.has(each.id)),
		sessions: device.sessions.filter((each) => pickedSessions.has(each.id)),
	});
	return {
		removed,
		// A record that changed between the check and the removal stayed: it counts too.
		unsynced: copies.unsynced + (copies.documents.length - removed),
	};
}
