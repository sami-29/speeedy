import {
	type BackupDocument,
	type BackupFile,
	clampPosition,
} from "@speeedy/contracts";
import {
	canonicalJson,
	claimsSetting,
	isPushableSetting,
	mergeDocument,
	mergeSession,
	mergeSettings,
	pickLatest,
	type SettingEntry,
	type SyncDocument,
} from "@speeedy/sync";
import { ownedBy } from "../library/owner.ts";
import type {
	DocumentMeta,
	RestoreBase,
	RestorePlan,
	StoredSession,
} from "../library/store.ts";

export type PlannedRestore = {
	plan: RestorePlan;
	/** Documents new to this Library. */
	documentsAdded: number;
	/** Documents whose text was already here, merged into the copy that is. */
	documentsMatched: number;
	sessionsAdded: number;
};

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const byId = <T extends { id: string }>(a: T, b: T) =>
	a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Only the fields Sync's rules merge. */
function syncFields(
	doc: Pick<
		DocumentMeta,
		| "id"
		| "contentHash"
		| "language"
		| "title"
		| "titleChangedAt"
		| "languageOverride"
		| "languageOverrideChangedAt"
		| "position"
		| "progress"
		| "positionChangedAt"
	>,
): SyncDocument {
	return {
		id: doc.id,
		contentHash: doc.contentHash,
		language: doc.language,
		title: doc.title,
		titleChangedAt: doc.titleChangedAt,
		languageOverride: doc.languageOverride,
		languageOverrideChangedAt: doc.languageOverrideChangedAt,
		position: { block: doc.position.block, offset: doc.position.offset },
		progress: doc.progress,
		positionChangedAt: doc.positionChangedAt,
	};
}

const later = (a: number | null, b: number | null): number | null =>
	a === null ? b : b === null ? a : Math.max(a, b);

/**
 * What a restore writes, worked out from the Library as it is and a file that has already
 * been read and checked. Pure: no storage, no clock. The rules are Sync's (`@speeedy/sync`),
 * apart from one: a Session held here keeps its document and its language.
 *
 * - A document whose text (content hash) is already here keeps its copy: the later Position,
 *   title and language override win, and its own source address stays. The file's new Sessions move to it.
 * - A new document keeps its ID unless this Library already uses it, for a document or a
 *   delete; then it takes a fresh one, so a file can never overwrite another document.
 * - Sessions only grow. One held here stays on its document, in its language, whatever the
 *   file says: a delete rewrites that language, so the file may be from before it, and a
 *   restore must not earn or take back Two languages. (Sync orders the same rewrite by its
 *   time instead, because devices have to reach one answer in any order.) Sessions the file adds
 *   can still move an achievement's `earnedAt` earlier when they are older than the ones
 *   here: achievements are worked out from Sessions, and those came first.
 * - Training results and Daily Goal changes are inserted once, and each setting wins by its
 *   own change time.
 * - Running it again on its own output writes nothing.
 */
export function planRestore(
	current: RestoreBase,
	backup: BackupFile,
	newId: () => string,
): PlannedRestore {
	const twins = new Map<string, DocumentMeta>();
	for (const meta of [...current.documents].sort(byId)) {
		if (!twins.has(meta.contentHash)) twins.set(meta.contentHash, meta);
	}
	const taken = new Set(current.takenIds);
	const libraryId = new Map<string, string>();
	const documents: RestorePlan["documents"] = [];
	let documentsAdded = 0;
	let documentsMatched = 0;

	for (const entry of [...backup.documents].sort(byId)) {
		const position = clampPosition(entry.position, entry.document);
		const twin = twins.get(entry.contentHash);
		if (twin !== undefined) {
			documentsMatched += 1;
			libraryId.set(entry.id, twin.id);
			const lastReadAt = later(twin.lastReadAt, entry.lastReadAt ?? null);
			// Another Account's copy: its choices are that Account's, and would reach this one's
			// account with this copy's next pass. Only when it was last read merges.
			if (twin.owner !== undefined && entry.owner !== twin.owner) {
				const next: DocumentMeta = { ...twin, lastReadAt };
				if (!same(next, twin)) documents.push({ meta: next });
				continue;
			}
			const merged = mergeDocument(
				syncFields(twin),
				syncFields({ ...entry, id: twin.id, position }),
			);
			// A copy nobody owned here takes the file's owner, but not its device-only choice,
			// which deletes from that account only when its owner made it here.
			const deviceOnly =
				twin.owner === undefined && entry.owner !== undefined
					? { value: twin.deviceOnly, at: twin.deviceOnlyChangedAt }
					: pickLatest(
							{ value: twin.deviceOnly, at: twin.deviceOnlyChangedAt },
							{
								value: entry.deviceOnly ?? false,
								at: entry.deviceOnlyChangedAt ?? 0,
							},
						);
			const owner = twin.owner ?? entry.owner;
			// Who chose device-only is not in the file: a choice the file brings has no chooser.
			const { deviceOnlyBy, ...rest } = twin;
			const keptChoice =
				deviceOnly.value === twin.deviceOnly &&
				deviceOnly.at === twin.deviceOnlyChangedAt;
			const next: DocumentMeta = {
				...rest,
				...merged,
				lastReadAt,
				deviceOnly: deviceOnly.value,
				deviceOnlyChangedAt: deviceOnly.at,
				...(keptChoice && deviceOnlyBy !== undefined ? { deviceOnlyBy } : {}),
				...ownedBy(owner),
			};
			if (!same(next, twin)) documents.push({ meta: next });
			continue;
		}
		let id = entry.id;
		while (taken.has(id)) id = newId();
		taken.add(id);
		libraryId.set(entry.id, id);
		const meta = newDocument(entry, id, position, backup.exportedAt);
		twins.set(entry.contentHash, meta);
		documents.push({ meta, document: entry.document });
		documentsAdded += 1;
	}

	const held = new Map(current.sessions.map((each) => [each.id, each]));
	const sessions: StoredSession[] = [];
	let sessionsAdded = 0;
	for (const each of [...backup.sessions].sort(byId)) {
		const incoming: StoredSession = {
			id: each.id,
			documentId:
				each.documentId === null
					? null
					: (libraryId.get(each.documentId) ?? each.documentId),
			date: each.date,
			startedAt: each.startedAt,
			activeMs: each.activeMs,
			wordsRead: each.wordsRead,
			wpm: each.wpm,
		};
		if (each.finished) incoming.finished = true;
		if (each.localOnly) incoming.localOnly = true;
		if (each.owner !== undefined) incoming.owner = each.owner;
		if (each.language !== undefined) incoming.language = each.language;
		const mine = held.get(each.id);
		if (mine === undefined) {
			sessions.push(incoming);
			sessionsAdded += 1;
			continue;
		}
		const {
			language: _either,
			languageChangedAt: _when,
			...grown
		} = mergeSession(mine, incoming);
		// Kept on this device only once, kept on this device only for good; owned here, owned
		// by the same Account still.
		const owner = mine.owner ?? incoming.owner;
		const next: StoredSession = {
			...grown,
			documentId: mine.documentId,
			...(mine.language === undefined ? {} : { language: mine.language }),
			...(mine.languageChangedAt === undefined
				? {}
				: { languageChangedAt: mine.languageChangedAt }),
			...(mine.localOnly || incoming.localOnly ? { localOnly: true } : {}),
			...ownedBy(owner),
		};
		if (!same(next, mine)) sessions.push(next);
	}

	const theirs: Record<string, SettingEntry> = {};
	for (const each of backup.settings) {
		const entry = { value: each.value, changedAt: each.changedAt };
		// One no push could carry would sit here unsynced for good (security review of ticket 98,
		// M3); a setting that never syncs keeps any value.
		if (claimsSetting(each.key) && !isPushableSetting(each.key, entry))
			continue;
		Object.defineProperty(theirs, each.key, {
			value: entry,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	}
	const settings: RestorePlan["settings"] = [];
	for (const [key, entry] of Object.entries(
		mergeSettings(current.settings, theirs),
	)) {
		const mine = Object.hasOwn(current.settings, key)
			? current.settings[key]
			: undefined;
		if (!same(entry, mine)) settings.push({ key, entry });
	}

	const goalIds = new Set(current.dailyGoalChanges.map((each) => each.id));
	const resultIds = new Set(current.trainingResults.map((each) => each.id));
	return {
		plan: {
			documents,
			sessions,
			settings,
			dailyGoalChanges: backup.dailyGoalChanges.filter(
				(each) => !goalIds.has(each.id),
			),
			trainingResults: backup.trainingResults.filter(
				(each) => !resultIds.has(each.id),
			),
		},
		documentsAdded,
		documentsMatched,
		sessionsAdded,
	};
}

/** A document new to this Library. Its source address is not in the file, so it has none. */
function newDocument(
	entry: BackupDocument,
	id: string,
	position: DocumentMeta["position"],
	exportedAt: number,
): DocumentMeta {
	return {
		id,
		title: entry.title,
		titleChangedAt: entry.titleChangedAt,
		language: entry.language,
		languageOverride: entry.languageOverride,
		languageOverrideChangedAt: entry.languageOverrideChangedAt,
		contentHash: entry.contentHash,
		source: entry.source ?? "own",
		sourceUrl: null,
		position,
		positionChangedAt: entry.positionChangedAt,
		progress: entry.progress,
		createdAt: entry.createdAt ?? exportedAt,
		lastReadAt:
			entry.lastReadAt !== undefined
				? entry.lastReadAt
				: entry.positionChangedAt > 0
					? entry.positionChangedAt
					: null,
		deviceOnly: entry.deviceOnly ?? false,
		deviceOnlyChangedAt: entry.deviceOnlyChangedAt ?? 0,
		...ownedBy(entry.owner),
		sync: { pending: false, remoteId: null },
	};
}
