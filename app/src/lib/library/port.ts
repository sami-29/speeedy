import { DOCUMENT_FORMAT_VERSION, validateDocument } from "@speeedy/contracts";
import {
	capTitle,
	type DeviceDocument,
	type DeviceState,
	type SyncSession,
	type SyncTombstone,
	syncFields,
	textSpeedFields,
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
		| "syncRecords"
		| "applySync"
		| "receiveDocument"
		| "markNewerFormat"
		| "load"
		| "list"
		| "get"
	>,
	options: LibraryPortOptions = {},
): SyncPort {
	const now = options.now ?? Date.now;
	const newId = options.newId ?? (() => crypto.randomUUID());
	/** Which Library the pass last read: one removed on sign-out since takes no writes. */
	let removals: number | undefined;
	return {
		async readDevice(generation): Promise<DeviceState> {
			const records = await store.syncRecords();
			// The first read is the one the pass's merge is made from.
			removals ??= records.removals;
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
		async document(id) {
			const meta = await store.get(id);
			return meta && deviceDocument(meta);
		},
		applyWrites: (writes) => store.applySync(writes, removals),
		async awaitingText(account) {
			const listed = await store.list();
			return listed
				.filter(
					(meta) =>
						meta.awaitingText === true &&
						meta.textGone !== true &&
						!(
							meta.newerFormat !== undefined &&
							meta.newerFormat > DOCUMENT_FORMAT_VERSION
						) &&
						// Another Account's document is never asked for under this one's session
						// (security review of ticket 55, L4).
						(meta.owner === undefined || meta.owner === account),
				)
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
				return "refused";
			}
			const version = newerVersion(parsed);
			if (version !== null) {
				await store.markNewerFormat(document.id, version);
				return "newer-format";
			}
			const checked = validateDocument(parsed);
			if (!checked.ok) return "refused";
			return (await store.receiveDocument(document, checked.document, owner))
				? "stored"
				: "refused";
		},
		newId,
		now,
	};
}

/** The format version of a text newer than this app reads, or null. */
function newerVersion(parsed: unknown): number | null {
	if (typeof parsed !== "object" || parsed === null) return null;
	const { version } = parsed as { version?: unknown };
	return typeof version === "number" &&
		Number.isSafeInteger(version) &&
		version > DOCUMENT_FORMAT_VERSION
		? version
		: null;
}

function deviceDocument(meta: DocumentMeta): DeviceDocument {
	const doc: DeviceDocument = {
		id: meta.id,
		contentHash: meta.contentHash,
		language: meta.language,
		// One from before titles were cut here would have the server refuse the document.
		title: capTitle(meta.title),
		titleChangedAt: meta.titleChangedAt,
		languageOverride: meta.languageOverride,
		languageOverrideChangedAt: meta.languageOverrideChangedAt,
		position: meta.position,
		progress: meta.progress,
		positionChangedAt: meta.positionChangedAt,
		...textSpeedFields(meta.wpm, meta.wpmChangedAt),
		deviceOnly: meta.deviceOnly,
		deviceOnlyChangedAt: meta.deviceOnlyChangedAt,
	};
	if (meta.deviceOnlyBy !== undefined) doc.deviceOnlyBy = meta.deviceOnlyBy;
	if (meta.owner !== undefined) doc.owner = meta.owner;
	if (meta.revivedAt !== undefined) doc.revivedAt = meta.revivedAt;
	if (meta.holdUntil !== undefined) doc.holdUntil = meta.holdUntil;
	if (meta.awaitingText === true) doc.awaitingText = true;
	if (meta.textGone === true) doc.textGone = true;
	return doc;
}

function tombstone({
	id,
	contentHash,
	deletedAt,
	owner,
	undoUntil,
}: Tombstone): SyncTombstone {
	return {
		id,
		contentHash,
		deletedAt,
		...ownedBy(owner),
		...(undoUntil === undefined ? {} : { undoUntil }),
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
