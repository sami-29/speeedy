import {
	DELETED_RETYPE_PLACE,
	isContentHash,
	isDeletedRetypePlace,
	isRetypePlace,
	isRetypePlaceValue,
	type RetypePlace,
	retypePlaceHashOf,
	retypePlaceKey,
} from "@speeedy/contracts";
import type { LocalWrite, SettingEntry } from "@speeedy/sync";
import type { LibraryStore } from "../library/store.ts";
import type { RetypeStore } from "./store.ts";

// Retype typing places on every device (ticket 124). The device's own store (`store.ts`) is
// what typing reads and writes; a place of a synced document is also a Library setting,
// `retypePlace:<contentHash>`, that Sync merges like any other setting. A delete is a delete
// marker with its own time, so the later change wins; a document kept on this device only
// never records its key. After each pass, what the Library holds is laid over the device's
// places.

type PlaceEntry = Pick<LibraryStore, "setSetting">;
type PlaceReader = Pick<LibraryStore, "list">;
type PlaceStore = Pick<LibraryStore, "settings">;
type RetypeReader = Pick<RetypeStore, "getPlace">;

const plainPlace = (place: RetypePlace): RetypePlace => ({
	offset: place.offset,
	finishedWords: place.finishedWords,
});

/** Keeps a place in the Library, so Sync sends it. */
export function recordRetypePlace(
	store: PlaceEntry,
	contentHash: string,
	place: RetypePlace,
): Promise<void> {
	if (!isContentHash(contentHash) || !isRetypePlace(place))
		return Promise.resolve();
	return store.setSetting(retypePlaceKey(contentHash), plainPlace(place));
}

/** Keeps a place's delete in the Library, so it reaches every device and the server. */
export function recordRetypePlaceDeleted(
	store: PlaceEntry,
	contentHash: string,
): Promise<void> {
	if (!isContentHash(contentHash)) return Promise.resolve();
	return store.setSetting(retypePlaceKey(contentHash), {
		...DELETED_RETYPE_PLACE,
	});
}

/**
 * Whether a document with this text is on this device and not kept here only. A document
 * kept on this device only never sends its key; two documents sharing a text sync it when at
 * least one of them syncs.
 */
export async function placeMaySync(
	store: PlaceReader,
	contentHash: string,
): Promise<boolean> {
	if (!isContentHash(contentHash)) return false;
	const documents = await store.list();
	for (const document of documents) {
		if (document.contentHash !== contentHash) continue;
		if (!document.deviceOnly) return true;
	}
	return false;
}

async function holdsPlace(
	store: PlaceStore,
	retype: RetypeReader,
	contentHash: string,
): Promise<boolean> {
	if (!isContentHash(contentHash)) return false;
	if ((await retype.getPlace(contentHash)) !== null) return true;
	const settings = await store.settings();
	const entry = Object.hasOwn(settings, retypePlaceKey(contentHash))
		? settings[retypePlaceKey(contentHash)]
		: undefined;
	return entry !== undefined && isRetypePlace(entry.value);
}

/** Saves a place in the device's store and, for a synced document, in the Library too. */
export async function saveLocalPlace(
	store: PlaceReader & PlaceEntry,
	retype: Pick<RetypeStore, "savePlace">,
	contentHash: string,
	place: RetypePlace,
): Promise<boolean> {
	const saved = await retype.savePlace(contentHash, place);
	if (!saved) return false;
	if (await placeMaySync(store, contentHash))
		await recordRetypePlace(store, contentHash, place);
	return true;
}

/** Removes a place on this device and, for a synced document, records its delete for Sync. */
export async function removeLocalPlace(
	store: PlaceReader & PlaceEntry,
	retype: Pick<RetypeStore, "removePlace">,
	contentHash: string,
): Promise<void> {
	await retype.removePlace(contentHash);
	if (await placeMaySync(store, contentHash))
		await recordRetypePlaceDeleted(store, contentHash);
}

/**
 * The Library with the typing place's side effects:
 * - deleting a synced document deletes its place everywhere;
 * - turning "Keep on this device only" on for a synced document removes its place from the
 *   server, and turning it off records the local place again;
 * - undoing a delete records the kept place again;
 * - a document's delete from another device deletes its place here too.
 * A device-only document never records a key, and a sign-out that removes the synced Library
 * removes no place from the Account.
 */
export function syncingRetype(
	store: LibraryStore,
	options: { retype?: () => RetypeReader } = {},
): LibraryStore {
	const retype = options.retype ?? (() => ({ getPlace: async () => null }));
	const quietly = async (work: Promise<void>) => {
		try {
			await work;
		} catch {
			// A failing setting write must not break deleting, restoring or keeping a document.
		}
	};
	return {
		...store,
		async deleteDocument(id, contentHash) {
			const removed = await store.deleteDocument(id, contentHash);
			const meta = removed.meta;
			if (
				meta !== undefined &&
				!meta.deviceOnly &&
				(await holdsPlace(store, retype(), meta.contentHash))
			)
				await quietly(recordRetypePlaceDeleted(store, meta.contentHash));
			return removed;
		},
		async restoreDocument(removed) {
			const restored = await store.restoreDocument(removed);
			if (restored && !removed.meta.deviceOnly) {
				const place = await retype().getPlace(removed.meta.contentHash);
				if (place)
					await quietly(
						recordRetypePlace(store, removed.meta.contentHash, {
							offset: place.offset,
							finishedWords: place.finishedWords,
						}),
					);
			}
			return restored;
		},
		async setDeviceOnly(id, deviceOnly) {
			const before = await store.get(id);
			const next = await store.setDeviceOnly(id, deviceOnly);
			if (before !== null && before.deviceOnly !== next.deviceOnly) {
				if (next.deviceOnly) {
					if (await holdsPlace(store, retype(), next.contentHash))
						await quietly(recordRetypePlaceDeleted(store, next.contentHash));
				} else {
					const place = await retype().getPlace(next.contentHash);
					if (place)
						await quietly(
							recordRetypePlace(store, next.contentHash, {
								offset: place.offset,
								finishedWords: place.finishedWords,
							}),
						);
				}
			}
			return next;
		},
		async applySync(writes: readonly LocalWrite[], removals?: number) {
			const removedIds = writes
				.filter((write) => write.kind === "remove-document")
				.map((write) => write.id);
			const doomed: (string | null)[] = await Promise.all(
				removedIds.map(async (id) => {
					const meta = await store.get(id);
					return meta && !meta.deviceOnly ? meta.contentHash : null;
				}),
			);
			const had: boolean[] = await Promise.all(
				doomed.map(async (contentHash) =>
					contentHash === null
						? false
						: holdsPlace(store, retype(), contentHash),
				),
			);
			await store.applySync(writes, removals);
			const deletedByPass = new Set(
				writes.flatMap((write) => {
					if (
						write.kind !== "put-setting" ||
						!isDeletedRetypePlace(write.entry.value)
					)
						return [];
					const hash = retypePlaceHashOf(write.key);
					return hash === undefined ? [] : [hash];
				}),
			);
			for (let index = 0; index < doomed.length; index++) {
				const contentHash = doomed[index];
				if (
					contentHash !== null &&
					had[index] === true &&
					!deletedByPass.has(contentHash)
				)
					await quietly(recordRetypePlaceDeleted(store, contentHash));
			}
		},
		async removeSynced(account, expected) {
			return store.removeSynced(account, expected);
		},
	};
}

/**
 * Lays the Library's typing places over the device's store after a Sync pass or a restore:
 * places changed elsewhere are kept, deletes remove them, a place kept through an undo window
 * stays, and a local place of a synced document the Library did not hold yet is recorded so
 * Sync sends it. Documents kept on this device only neither receive nor record a key. True
 * when a local place changed.
 */
export async function takeSyncedRetypePlaces(
	store: Pick<LibraryStore, "list" | "tombstones" | "settings" | "setSetting">,
	retype: Pick<
		RetypeStore,
		"getPlace" | "placeHashes" | "savePlace" | "removePlace"
	>,
	options: { now?: () => number } = {},
): Promise<boolean> {
	const now = (options.now ?? Date.now)();
	const [documents, settings, tombstones] = await Promise.all([
		store.list(),
		store.settings(),
		store.tombstones(),
	]);
	const hasSyncedDocument = (hash: string) =>
		documents.some(
			(document) => document.contentHash === hash && !document.deviceOnly,
		);
	const deviceOnlyHash = (hash: string) =>
		documents.some((document) => document.contentHash === hash) &&
		!hasSyncedDocument(hash);
	const undoable = new Set(
		tombstones
			.filter(
				(tombstone) =>
					tombstone.undoUntil !== undefined && tombstone.undoUntil > now,
			)
			.map((tombstone) => tombstone.contentHash),
	);

	let changed = false;
	const local = new Set(await retype.placeHashes());

	for (const [key, entry] of Object.entries(settings)) {
		const hash = retypePlaceHashOf(key);
		if (hash === undefined || !isRetypePlaceValue(entry.value)) continue;
		if (deviceOnlyHash(hash)) continue;
		if (isDeletedRetypePlace(entry.value)) {
			// Undo can still bring the document back: its place stays through that window.
			if (undoable.has(hash)) continue;
			if (local.has(hash)) {
				await retype.removePlace(hash);
				local.delete(hash);
				changed = true;
			}
			continue;
		}
		if (!hasSyncedDocument(hash)) continue;
		const held = await retype.getPlace(hash);
		if (
			held !== null &&
			held.offset === entry.value.offset &&
			held.finishedWords === entry.value.finishedWords
		)
			continue;
		await retype.savePlace(hash, entry.value);
		local.add(hash);
		changed = true;
	}

	for (const hash of [...local]) {
		if (!hasSyncedDocument(hash)) continue;
		const key = retypePlaceKey(hash);
		const entry: SettingEntry | undefined = Object.hasOwn(settings, key)
			? settings[key]
			: undefined;
		if (entry !== undefined && isRetypePlaceValue(entry.value)) {
			if (isRetypePlace(entry.value)) continue;
			if (undoable.has(hash)) continue;
			continue;
		}
		const place = await retype.getPlace(hash);
		if (place) await store.setSetting(key, plainPlace(place));
	}
	return changed;
}
