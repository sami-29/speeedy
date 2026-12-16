import { validateDocument } from "@speeedy/contracts";
import {
	type DeviceDocument,
	type DeviceState,
	type SyncSession,
	type SyncTombstone,
	syncFields,
} from "@speeedy/sync";
import type { SyncPort } from "../sync/engine.ts";
import { ownedBy } from "./owner.ts";
import type {
	DocumentMeta,
	LibraryStore,
	StoredSession,
	Tombstone,
} from "./store.ts";

// The Library as Sync sees it. Every record is copied field by field into Sync's shape, so a
// field the Library adds later stays on the device until someone names it here: a page's
// source URL in particular never leaves (security review of #67).

export type LibraryPortOptions = {
	now?: () => number;
	newId?: () => string;
};

export function createLibraryPort(
	store: Pick<
		LibraryStore,
		"syncRecords" | "applySync" | "receiveDocument" | "load" | "list"
	>,
	options: LibraryPortOptions = {},
): SyncPort {
	const now = options.now ?? Date.now;
	const newId = options.newId ?? (() => crypto.randomUUID());
	return {
		async readDevice(generation): Promise<DeviceState> {
			const records = await store.syncRecords();
			return {
				generation,
				documents: records.documents.map(deviceDocument),
				tombstones: records.tombstones.map(tombstone),
				sessions: records.sessions.map(session),
				settings: records.settings,
				dailyGoalChanges: records.dailyGoalChanges.map(
					({ id, minutes, effectiveDate, changedAt, owner, localOnly }) => ({
						id,
						minutes,
						effectiveDate,
						changedAt,
						...ownedBy(owner),
						...(localOnly ? { localOnly } : {}),
					}),
				),
				trainingResults: records.trainingResults.map(
					({ id, kind, completedAt, scores, owner, localOnly }) => ({
						id,
						kind,
						completedAt,
						scores,
						...ownedBy(owner),
						...(localOnly ? { localOnly } : {}),
					}),
				),
			};
		},
		applyWrites: (writes) => store.applySync(writes),
		async awaitingText() {
			const listed = await store.list();
			return listed
				.filter((meta) => meta.awaitingText === true)
				.sort(
					(a, b) =>
						b.positionChangedAt - a.positionChangedAt ||
						(a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
				)
				.map((meta) => syncFields(deviceDocument(meta)));
		},
		async textOf(id) {
			const loaded = await store.load(id);
			return loaded ? JSON.stringify(loaded.document) : null;
		},
		async receive(document, text, owner) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(text);
			} catch {
				return;
			}
			const checked = validateDocument(parsed);
			if (!checked.ok) return;
			await store.receiveDocument(document, checked.document, owner);
		},
		newId,
		now,
	};
}

function deviceDocument(meta: DocumentMeta): DeviceDocument {
	const doc: DeviceDocument = {
		id: meta.id,
		contentHash: meta.contentHash,
		language: meta.language,
		title: meta.title,
		titleChangedAt: meta.titleChangedAt,
		languageOverride: meta.languageOverride,
		languageOverrideChangedAt: meta.languageOverrideChangedAt,
		position: meta.position,
		progress: meta.progress,
		positionChangedAt: meta.positionChangedAt,
		deviceOnly: meta.deviceOnly,
		deviceOnlyChangedAt: meta.deviceOnlyChangedAt,
	};
	if (meta.deviceOnlyBy !== undefined) doc.deviceOnlyBy = meta.deviceOnlyBy;
	if (meta.owner !== undefined) doc.owner = meta.owner;
	if (meta.holdUntil !== undefined) doc.holdUntil = meta.holdUntil;
	return doc;
}

function tombstone({
	id,
	contentHash,
	deletedAt,
	owner,
}: Tombstone): SyncTombstone {
	return {
		id,
		contentHash,
		deletedAt,
		...ownedBy(owner),
	};
}

function session(stored: StoredSession): SyncSession {
	const out: SyncSession = {
		id: stored.id,
		documentId: stored.documentId,
		date: stored.date,
		startedAt: stored.startedAt,
		activeMs: stored.activeMs,
		wordsRead: stored.wordsRead,
		wpm: stored.wpm,
	};
	if (stored.finished) out.finished = true;
	if (stored.localOnly) out.localOnly = true;
	if (stored.owner !== undefined) out.owner = stored.owner;
	if (stored.language) out.language = stored.language;
	if (stored.languageChangedAt !== undefined)
		out.languageChangedAt = stored.languageChangedAt;
	return out;
}
