/**
 * The Library: everything Speeedy keeps on this device, in one IndexedDB database. This is
 * the only module that touches it, so Sync, the backup file and the 1.x import all build on
 * the interface below and never on the tables.
 *
 * The schema is versioned (`SCHEMA_VERSION`). A document's text lives in its own table, so
 * listing the Library never reads a Document, and a Document is checked by the contracts
 * validator on the way in and on the way out. A damaged record is skipped, never purged.
 */

import {
	clampPosition,
	type Document,
	hashDocument,
	isPosition,
	isSessionLanguage,
	isTextSpeed,
	normalizeLanguageTag,
	type Position,
	speedTimeAt,
	validateDocument,
} from "@speeedy/contracts";
import type { SessionRecord } from "@speeedy/engine";
import {
	believedHere,
	canonicalJson,
	capTitle,
	type LocalWrite,
	mergeDocument,
	pickLatest,
	type SyncDocument,
	type SyncSession,
	syncFields,
	textSpeedFields,
} from "@speeedy/sync";
import {
	type DBSchema,
	type IDBPDatabase,
	type IDBPTransaction,
	openDB,
} from "idb";
import { ownedBy } from "./owner.ts";

/** Bump with a new `upgrade` step whenever a table changes shape. */
export const SCHEMA_VERSION = 1;

export const LIBRARY_DB_NAME = "speeedy-library";

/**
 * How long a new import stays off Sync, so the reader can still keep it on this device only.
 * The page going away sends it sooner.
 */
export const IMPORT_HOLD_MS = 30_000;

/** How long the reader can undo a delete. Sync leaves it alone until then. */
export const UNDO_MS = 5_000;

/**
 * How long a sign-out that removed the synced Library keeps Sync's writes out, when neither
 * its end nor the next sign-in is heard of: the page went away in the middle.
 */
const SIGN_OUT_MS = 10 * 60_000;

/** Where a document came from. Session analytics report it as an enum. */
export type DocumentSource = "own" | "demo" | "share";

/**
 * A document's record. Each field the reader can change has its own change time, so Sync
 * merges each one by last-write-wins (`@speeedy/sync`); a time of 0 means never changed.
 */
export type DocumentMeta = {
	id: string;
	title: string;
	titleChangedAt: number;
	/** The language the parser detected: a BCP 47 tag, `und` when unknown. */
	language: string;
	/** The reader's own choice, which wins over `language`. */
	languageOverride: string | null;
	languageOverrideChangedAt: number;
	/**
	 * The text's own speed (Text Speed), in words per minute. Not set, or null, means it follows
	 * the reader's Usual Speed. A record kept before Text Speeds has neither field.
	 */
	wpm?: number | null;
	/** When `wpm` last changed. 0 or not set: never. */
	wpmChangedAt?: number;
	/**
	 * SHA-256 of the text and its structure (each block's kind, heading level and list
	 * depth), used to deduplicate here and to merge same-text documents across devices.
	 */
	contentHash: string;
	source: DocumentSource;
	/** Where the page came from. It never leaves this device. */
	sourceUrl: string | null;
	position: Position;
	/**
	 * When `position` was last read, on whichever device read it. 0 until it is first read,
	 * so a fresh copy never beats a real read elsewhere.
	 */
	positionChangedAt: number;
	/** The share of the text before `position`, 0 to 1. */
	progress: number;
	createdAt: number;
	lastReadAt: number | null;
	/** Kept off Sync on the reader's say-so. */
	deviceOnly: boolean;
	deviceOnlyChangedAt: number;
	/**
	 * The Account signed in when `deviceOnly` last changed; none signed out. Only the owner's
	 * own choice deletes the document from its account.
	 */
	deviceOnlyBy?: string;
	/** The Account signed in when it was made, or that it first synced to; none signed out. */
	owner?: string;
	/** When Undo last brought it back, so the delete it undid never removes it. */
	revivedAt?: number;
	/** A new import stays off Sync until then (`IMPORT_HOLD_MS`). */
	holdUntil?: number;
	/**
	 * From the account, with its text still to download (ticket 55): listed, but not readable
	 * until `receiveDocument` brings the text.
	 */
	awaitingText?: true;
	/**
	 * Awaited, and the account no longer holds its text either: the server copy was wiped
	 * before it downloaded here (ticket 56). Importing the same file again brings it back.
	 */
	textGone?: true;
	/**
	 * Awaited, and the account's text is in this document format, newer than this app reads:
	 * "Update Speeedy to open this document" (ticket 56). Downloaded again once it can be read.
	 */
	newerFormat?: number;
	sync: { pending: boolean; remoteId: string | null };
};

export type Tombstone = {
	id: string;
	kind: "document";
	contentHash: string;
	deletedAt: number;
	/** The Account signed in when it was deleted, which alone is sent it; none signed out. */
	owner?: string;
	/** Until when it can be undone (`UNDO_MS`). Every tab's Sync leaves it until then. */
	undoUntil?: number;
};

export type SettingEntry = {
	value: unknown;
	changedAt: number;
	/** The Account signed in when it changed, or that it synced to; none signed out. */
	owner?: string;
	/** Changed signed out and kept on this device only, at the question. */
	localOnly?: true;
};

export type DailyGoalChange = {
	id: string;
	minutes: number;
	/** The local calendar date the goal applies from, `YYYY-MM-DD`. */
	effectiveDate: string;
	changedAt: number;
	/** The Account signed in when it was made, or that it first synced to; none signed out. */
	owner?: string;
	/** Kept on this device only by a First sync the reader answered Keep. */
	localOnly?: true;
};

export type StoredSession = SessionRecord & {
	id: string;
	documentId: string | null;
	/** Recorded while its document was kept on this device only: Sync never sends it. */
	localOnly?: true;
	/** The Account signed in when it was made, or that it first synced to; none signed out. */
	owner?: string;
	/**
	 * The language its document was read in, as one primary language (`en` for `en-GB`), the
	 * reader's choice first: recorded when it is saved, and again when its document is
	 * deleted. None for `und` or text that is not kept. Two languages reads it only once the
	 * document has left the Library.
	 */
	language?: string;
	/** When deleting its document last rewrote `language`, so Sync keeps that rewrite. */
	languageChangedAt?: number;
};

export type TrainingResult = {
	id: string;
	kind: string;
	completedAt: number;
	scores: Record<string, number>;
	/** The Account signed in when it was made, or that it first synced to; none signed out. */
	owner?: string;
	/** Kept on this device only by a First sync the reader answered Keep. */
	localOnly?: true;
};

/** Everything the backup file carries, read in one transaction. */
export type LibrarySnapshot = {
	documents: { meta: DocumentMeta; document: Document }[];
	/** Documents left out because their record or their text is damaged. */
	skipped: number;
	sessions: StoredSession[];
	trainingResults: TrainingResult[];
	settings: Record<string, SettingEntry>;
	dailyGoalChanges: DailyGoalChange[];
};

/** Everything Sync reads of the Library, at one moment. Texts are never read here. */
export type SyncRecords = {
	documents: DocumentMeta[];
	tombstones: Tombstone[];
	sessions: StoredSession[];
	settings: Record<string, SettingEntry>;
	dailyGoalChanges: DailyGoalChange[];
	trainingResults: TrainingResult[];
	/** How many sign-outs had removed the synced Library by then (see `applySync`). */
	removals: number;
};

/** What a restore sees of the Library, read inside its transaction. */
export type RestoreBase = {
	documents: DocumentMeta[];
	/**
	 * Every ID a new document must not take: documents (damaged ones too), their texts, and
	 * deleted documents.
	 */
	takenIds: Set<string>;
	sessions: StoredSession[];
	settings: Record<string, SettingEntry>;
	dailyGoalChanges: DailyGoalChange[];
	trainingResults: TrainingResult[];
};

/** The writes a restore makes. `document` is the text of a document that is new here. */
export type RestorePlan = {
	documents: { meta: DocumentMeta; document?: Document }[];
	sessions: StoredSession[];
	settings: { key: string; entry: SettingEntry }[];
	dailyGoalChanges: DailyGoalChange[];
	trainingResults: TrainingResult[];
};

/** What `deleteDocument` hands back, so `restoreDocument` can undo it. */
export type RemovedDocument = {
	meta: DocumentMeta;
	content: ContentRecord | undefined;
	deletedAt: number;
};

export type LibraryErrorCode =
	| "invalid-document"
	| "invalid-title"
	| "invalid-argument"
	| "not-found"
	| "newer-schema"
	/** The synced Library was removed on sign-out: Sync puts nothing back. */
	| "signing-out"
	| "unavailable";

export class LibraryError extends Error {
	readonly code: LibraryErrorCode;

	constructor(code: LibraryErrorCode, message: string) {
		super(message);
		this.name = "LibraryError";
		this.code = code;
	}
}

type ContentRecord = { id: string; document: Document };
/** `at`: when the value was read, for a value a later reading must not lose to an older one. */
type MetaRecord = { key: string; value: unknown; at?: number };
type SettingRecord = SettingEntry & { key: string };

interface LibrarySchema extends DBSchema {
	documents: {
		key: string;
		value: DocumentMeta;
		indexes: { byHash: string };
	};
	contents: { key: string; value: ContentRecord };
	sessions: {
		key: string;
		value: StoredSession;
		indexes: { byStartedAt: number };
	};
	trainingResults: {
		key: string;
		value: TrainingResult;
		indexes: { byCompletedAt: number };
	};
	settings: { key: string; value: SettingRecord };
	dailyGoalChanges: {
		key: string;
		value: DailyGoalChange;
		indexes: { byDate: string };
	};
	tombstones: { key: string; value: Tombstone };
	meta: { key: string; value: MetaRecord };
}

type LibraryDb = IDBPDatabase<LibrarySchema>;

const CURRENT_KEY = "currentDocument";
/** The Account signed in on this device now, stamped on every record made. */
const SIGNED_IN_KEY = "signedIn";
/** Every Account ever signed in on this device. */
const ACCOUNTS_KEY = "accountsSeen";
/** When a sign-out that removes the synced Library began; gone once it ended. */
const SIGN_OUT_KEY = "signOutBegan";
/** How many times a sign-out removed the synced Library. */
const REMOVALS_KEY = "syncedLibraryRemovals";
/** The owner field for a record made now, from the `meta` store of the write's transaction. */
const signedInStamp = async (meta: {
	get(key: string): Promise<MetaRecord | undefined>;
}): Promise<{ owner?: string }> =>
	ownedBy((await meta.get(SIGNED_IN_KEY))?.value);
type MetaReader = { get(key: string): Promise<MetaRecord | undefined> };
/** The Accounts an `accountsSeen` record lists. */
const accountsIn = (seen: MetaRecord | undefined): string[] =>
	Array.isArray(seen?.value)
		? seen.value.filter((each): each is string => typeof each === "string")
		: [];
const removalsIn = async (meta: MetaReader): Promise<number> => {
	const held = (await meta.get(REMOVALS_KEY))?.value;
	return isNumber(held) ? held : 0;
};
/** Whether a sign-out is removing the synced Library now, in this tab or another. */
const signingOut = async (meta: MetaReader, now: number): Promise<boolean> => {
	const began = (await meta.get(SIGN_OUT_KEY))?.value;
	return isNumber(began) && began <= now && now - began < SIGN_OUT_MS;
};
/** A setting as the device keeps it: its value, when, whose, and whether it stays here. */
const settingEntry = (entry: SettingEntry): SettingEntry => ({
	value: entry.value,
	changedAt: entry.changedAt,
	...ownedBy(entry.owner),
	...(entry.localOnly === true ? { localOnly: true } : {}),
});
/** Where Sync re-keyed a document to, so a save under its old ID still lands (`moved:<old>`). */
const movedKey = (id: string) => `moved:${id}`;

/**
 * The document the reader opened as `given`: Sync may have re-keyed that text since, and
 * another text may have taken the old ID. Follows the re-keys to the text with `contentHash`.
 */
async function openedAs(
	tx: IDBPTransaction<LibrarySchema, ("documents" | "meta")[], "readwrite">,
	given: string,
	contentHash: string | undefined,
): Promise<DocumentMeta | undefined> {
	const documents = tx.objectStore("documents");
	let at = given;
	for (let hop = 0; hop < 8; hop++) {
		const held = await documents.get(at);
		if (
			isMeta(held) &&
			(contentHash === undefined || held.contentHash === contentHash)
		)
			return held;
		const moved = await tx.objectStore("meta").get(movedKey(at));
		if (typeof moved?.value !== "string") return undefined;
		at = moved.value;
	}
	return undefined;
}
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type AddDocumentInput = {
	document: Document;
	title: string;
	language: string;
	source?: DocumentSource;
	sourceUrl?: string | null;
	/** For the 1.x import: when the text was first kept, from its old record. */
	createdAt?: number;
	/** For the 1.x import: where the reader had got to, and when. */
	resume?: { position: Position; progress: number; readAt: number };
};

export type LibraryStore = {
	/** Keep a document. The same text added twice is kept once and `duplicate` says so. */
	addDocument(
		input: AddDocumentInput,
	): Promise<{ meta: DocumentMeta; duplicate: boolean }>;
	/** Every readable document, the most recently read first. */
	list(): Promise<DocumentMeta[]>;
	get(id: string): Promise<DocumentMeta | null>;
	/** A document with its text, or null when it is missing or damaged. */
	load(id: string): Promise<{ meta: DocumentMeta; document: Document } | null>;
	rename(id: string, title: string): Promise<DocumentMeta>;
	/** `null` goes back to the detected language. */
	setLanguageOverride(
		id: string,
		language: string | null,
	): Promise<DocumentMeta>;
	/**
	 * Save where the reader is, under the ID the document was opened with. With the text's
	 * `contentHash`, a Position saved after Sync re-keyed that text lands on it, never on
	 * another text that has since taken the old ID.
	 */
	savePosition(
		id: string,
		position: Position,
		progress: number,
		contentHash?: string,
		/**
		 * `readAt`: a Position read then and kept since (a page that went away first). The
		 * Library keeps a later read it already holds instead.
		 */
		options?: { readAt?: number },
	): Promise<void>;
	/**
	 * Set the text's own speed, or `null` to have it follow the Usual Speed again. Like
	 * `savePosition`, it follows a re-key to the text it was opened as. `changedAt`: when the
	 * reader made the change; it is stamped later than the time held, whatever that is.
	 * `recovered`: a change kept from a page that went away first, stamped `changedAt`, which a
	 * later change already held wins over.
	 */
	setTextSpeed(
		id: string,
		wpm: number | null,
		contentHash?: string,
		options?: { changedAt?: number; recovered?: boolean },
	): Promise<DocumentMeta>;
	setDeviceOnly(id: string, deviceOnly: boolean): Promise<DocumentMeta>;
	/**
	 * Take a Position Sync brought from another device, with that device's read time, when it
	 * is the later one. True when it was taken.
	 */
	applyRemotePosition(
		id: string,
		remote: Pick<DocumentMeta, "position" | "progress" | "positionChangedAt">,
	): Promise<boolean>;
	/**
	 * Deletes it everywhere it synced to. One whose text is gone (`textGone`) leaves this
	 * device only, and is listed again when the account holds it. With `contentHash`, only
	 * while `id` holds that text: one Sync has put another text under is not found.
	 */
	deleteDocument(id: string, contentHash?: string): Promise<RemovedDocument>;
	/**
	 * Undo a delete. False when the same text has been added again since. Listed again by Sync
	 * under its own ID, it gets its text back there.
	 */
	restoreDocument(removed: RemovedDocument): Promise<boolean>;
	tombstones(): Promise<Tombstone[]>;

	/** The document `/reader` resumes, or null. */
	currentId(): Promise<string | null>;
	/**
	 * With `contentHash`, like `savePosition`, it follows a re-key to the text opened as `id`,
	 * and leaves no current text when the Library no longer holds it. Returns the ID made
	 * current.
	 */
	setCurrent(id: string | null, contentHash?: string): Promise<string | null>;

	/**
	 * Sets a setting as of now, for the Account signed in. `unowned`: for nobody, so the next Sync
	 * pass asks before it goes up, as for a setting changed signed out (ticket 98, M2).
	 */
	setSetting(
		key: string,
		value: unknown,
		options?: { unowned?: true },
	): Promise<void>;
	/**
	 * Rewrites a setting as of `changedAt`, keeping whose it is and whether it stays here: Sync
	 * settling a clash on a value it brought (ticket 98). Nothing changes unless the setting is
	 * held and older than `changedAt`.
	 */
	reviseSetting(key: string, value: unknown, changedAt: number): Promise<void>;
	/** Only what was set, each with its own change time. Nothing is filled from defaults. */
	settings(): Promise<Record<string, SettingEntry>>;
	/**
	 * Every setting as the device keeps it, with whose it is and whether it stays here, the
	 * Account signed in (null signed out) and every Account seen, read at one moment.
	 */
	settingsWithOwners(): Promise<{
		signedIn: string | null;
		accountsSeen: string[];
		settings: Record<string, SettingEntry>;
	}>;
	setDailyGoal(change: {
		minutes: number;
		effectiveDate: string;
	}): Promise<DailyGoalChange>;
	dailyGoalChanges(): Promise<DailyGoalChange[]>;
	addSession(
		session: SessionRecord & { documentId: string | null },
	): Promise<StoredSession>;
	sessions(): Promise<StoredSession[]>;
	addTrainingResult(result: {
		kind: string;
		scores: Record<string, number>;
	}): Promise<TrainingResult>;
	trainingResults(): Promise<TrainingResult[]>;

	/**
	 * The Account signed in on this device, or null signed out. Every record made from now on
	 * belongs to it. `at`, when the reading was taken (now by default): a reading older than
	 * the one held is only added to `accountsSeen`, so a slow answer cannot undo a newer one.
	 */
	setSignedIn(account: string | null, at?: number): Promise<void>;
	/** Every Account ever signed in on this device. */
	accountsSeen(): Promise<string[]>;

	/** Everything Sync reads, at one moment. */
	syncRecords(): Promise<SyncRecords>;
	/**
	 * Apply the writes a Sync merge made, in order and in one transaction. `add-document` lists
	 * the document with its text still awaited, which `receiveDocument` brings later; a write
	 * naming a document this Library no longer holds is skipped. `removals`: the count
	 * `syncRecords` gave the merge. Throws `signing-out`, and writes nothing, while a sign-out
	 * removes the synced Library or when one has since.
	 */
	applySync(writes: readonly LocalWrite[], removals?: number): Promise<void>;
	/**
	 * The text of a document listed from the account while it was awaited. It fills that record
	 * only: false when the text does not hash to it, or when this Library no longer lists it,
	 * awaits it, or holds it for `owner` (security review of ticket 55, M1).
	 */
	receiveDocument(
		record: SyncDocument,
		document: Document,
		owner?: string,
	): Promise<boolean>;
	/**
	 * The account's text for this awaited document is in a newer format than this app reads:
	 * it stays listed, and says so, until an update can open it.
	 */
	markNewerFormat(id: string, version: number): Promise<void>;
	/**
	 * Sign-out's "Also remove my synced Library from this device" (ticket 56): removes
	 * `account`'s documents (text, Position, the current-document pointer) and Sessions that
	 * are still exactly as `expected` was read, and nothing of anyone else's. A record changed
	 * since stays. Returns how many documents went.
	 *
	 * Between `beginSignOut` and `endSignOut`, or the next sign-in, Sync writes nothing here,
	 * whichever tab it runs in, so nothing removed is listed again (security review of 56, H1).
	 */
	beginSignOut(): Promise<void>;
	/** The sign-out did not happen: Sync may write again. */
	endSignOut(): Promise<void>;
	removeSynced(
		account: string,
		expected: { documents: SyncDocument[]; sessions: SyncSession[] },
	): Promise<number>;

	/** Everything the backup file carries, read at one moment. */
	backupSnapshot(): Promise<LibrarySnapshot>;
	/**
	 * Apply a restore in one transaction. `build` is given the Library as it is inside the
	 * transaction and returns the writes; if it throws or any write fails, nothing changes.
	 */
	restore(build: (current: RestoreBase) => RestorePlan): Promise<void>;

	/** Close the connection. The next call opens it again. */
	close(): void;
};

export type LibraryStoreOptions = {
	/** The IndexedDB name. Tests use their own. */
	name?: string;
	now?: () => number;
	newId?: () => string;
};

/** The language a document is read in. */
export function effectiveLanguage(
	meta: Pick<DocumentMeta, "language" | "languageOverride">,
): string {
	return meta.languageOverride ?? meta.language;
}

/** The text's own speed, or null while it follows the Usual Speed. */
export function textSpeed(meta: Pick<DocumentMeta, "wpm">): number | null {
	return meta.wpm ?? null;
}

/**
 * The one primary language a document counts as for Two languages (`en` for `en-GB`), the
 * reader's choice first, or null for `und`. Its Sessions record it when they are saved and
 * again when the document is deleted.
 */
export function languageReadIn(
	meta: Pick<DocumentMeta, "language" | "languageOverride">,
): string | null {
	return normalizeLanguageTag(effectiveLanguage(meta));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isNumber = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);

/** A record that is complete enough to show and edit. Anything less is skipped. */
function isMeta(value: unknown): value is DocumentMeta {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === "string" &&
		typeof value.title === "string" &&
		isNumber(value.titleChangedAt) &&
		typeof value.language === "string" &&
		(value.languageOverride === null ||
			typeof value.languageOverride === "string") &&
		isNumber(value.languageOverrideChangedAt) &&
		// Kept before Text Speeds: neither field, and the text follows the Usual Speed.
		(value.wpm === undefined || value.wpm === null || isTextSpeed(value.wpm)) &&
		(value.wpmChangedAt === undefined || isNumber(value.wpmChangedAt)) &&
		typeof value.contentHash === "string" &&
		(value.source === "own" ||
			value.source === "demo" ||
			value.source === "share") &&
		(value.sourceUrl === null || typeof value.sourceUrl === "string") &&
		isPosition(value.position) &&
		isNumber(value.positionChangedAt) &&
		isNumber(value.progress) &&
		isNumber(value.createdAt) &&
		(value.lastReadAt === null || isNumber(value.lastReadAt)) &&
		typeof value.deviceOnly === "boolean" &&
		isNumber(value.deviceOnlyChangedAt) &&
		(value.deviceOnlyBy === undefined ||
			typeof value.deviceOnlyBy === "string") &&
		(value.owner === undefined || typeof value.owner === "string") &&
		(value.revivedAt === undefined || isNumber(value.revivedAt)) &&
		(value.holdUntil === undefined || isNumber(value.holdUntil)) &&
		(value.awaitingText === undefined || value.awaitingText === true) &&
		(value.textGone === undefined || value.textGone === true) &&
		(value.newerFormat === undefined || isNumber(value.newerFormat)) &&
		isRecord(value.sync)
	);
}

/** The key Sync merges on and the backup file is checked against (shared from @speeedy/contracts). */
export { hashDocument };

function checkLanguage(language: string): void {
	if (!LANGUAGE_TAG.test(language)) {
		throw new LibraryError(
			"invalid-argument",
			`"${language}" is not a language tag`,
		);
	}
}

const isDate = (value: unknown): value is string => {
	if (typeof value !== "string" || !LOCAL_DATE.test(value)) return false;
	const parsed = new Date(`${value}T00:00:00Z`);
	return (
		!Number.isNaN(parsed.getTime()) &&
		parsed.toISOString().slice(0, 10) === value
	);
};

function checkDate(date: string): void {
	if (!isDate(date)) {
		throw new LibraryError("invalid-argument", `"${date}" is not a date`);
	}
}

const isCount = (value: unknown): value is number =>
	isNumber(value) && value >= 0;

/** A Session that could have happened. Anything less is refused on the way in and skipped on the way out. */
function isSession(value: unknown): value is StoredSession {
	if (!isRecord(value)) return false;
	return (
		typeof value.id === "string" &&
		isDate(value.date) &&
		isNumber(value.startedAt) &&
		isCount(value.activeMs) &&
		Number.isInteger(value.wordsRead) &&
		isCount(value.wordsRead) &&
		isCount(value.wpm) &&
		(value.documentId === null || typeof value.documentId === "string") &&
		(value.finished === undefined || value.finished === true) &&
		(value.localOnly === undefined || value.localOnly === true) &&
		(value.owner === undefined || typeof value.owner === "string") &&
		(value.language === undefined || isSessionLanguage(value.language)) &&
		(value.languageChangedAt === undefined || isNumber(value.languageChangedAt))
	);
}

const recency = (meta: DocumentMeta) => meta.lastReadAt ?? meta.createdAt;

/** A document from the account, as this Library first keeps it. */
function fromAccount(record: SyncDocument, createdAt: number): DocumentMeta {
	return {
		id: record.id,
		title: record.title,
		titleChangedAt: record.titleChangedAt,
		language: record.language,
		languageOverride: record.languageOverride,
		languageOverrideChangedAt: record.languageOverrideChangedAt,
		contentHash: record.contentHash,
		source: "own",
		// The account never holds one: it stays on the device that kept the page.
		sourceUrl: null,
		position: record.position,
		positionChangedAt: record.positionChangedAt,
		progress: record.progress,
		...textSpeedFields(record.wpm, record.wpmChangedAt),
		createdAt,
		lastReadAt: record.positionChangedAt > 0 ? record.positionChangedAt : null,
		deviceOnly: false,
		deviceOnlyChangedAt: 0,
		sync: { pending: false, remoteId: record.id },
	};
}

export function createLibraryStore(
	options: LibraryStoreOptions = {},
): LibraryStore {
	const name = options.name ?? LIBRARY_DB_NAME;
	const now = options.now ?? Date.now;
	const newId = options.newId ?? (() => crypto.randomUUID());

	let connection: Promise<LibraryDb> | undefined;

	const connect = async (): Promise<LibraryDb> => {
		try {
			const db = await openDB<LibrarySchema>(name, SCHEMA_VERSION, {
				upgrade(upgrading, oldVersion) {
					if (oldVersion < 1) {
						upgrading
							.createObjectStore("documents", { keyPath: "id" })
							.createIndex("byHash", "contentHash");
						upgrading.createObjectStore("contents", { keyPath: "id" });
						upgrading
							.createObjectStore("sessions", { keyPath: "id" })
							.createIndex("byStartedAt", "startedAt");
						upgrading
							.createObjectStore("trainingResults", { keyPath: "id" })
							.createIndex("byCompletedAt", "completedAt");
						upgrading.createObjectStore("settings", { keyPath: "key" });
						upgrading
							.createObjectStore("dailyGoalChanges", { keyPath: "id" })
							.createIndex("byDate", "effectiveDate");
						upgrading.createObjectStore("tombstones", { keyPath: "id" });
						upgrading.createObjectStore("meta", { keyPath: "key" });
					}
				},
				// Another tab wants a newer schema: let it through.
				blocking() {
					connection = undefined;
					db.close();
				},
				terminated() {
					connection = undefined;
				},
			});
			return db;
		} catch (error) {
			if (error instanceof DOMException && error.name === "VersionError") {
				throw new LibraryError(
					"newer-schema",
					"This Library was written by a newer version of Speeedy.",
				);
			}
			throw new LibraryError(
				"unavailable",
				"This browser would not open the Library.",
			);
		}
	};

	const database = (): Promise<LibraryDb> => {
		if (!connection) {
			const opening = connect();
			connection = opening;
			opening.catch(() => {
				if (connection === opening) connection = undefined;
			});
		}
		return connection;
	};

	const update = async (
		id: string,
		change: (meta: DocumentMeta) => DocumentMeta,
	): Promise<DocumentMeta> => {
		const db = await database();
		const tx = db.transaction("documents", "readwrite");
		const meta = await tx.store.get(id);
		if (!isMeta(meta)) {
			tx.abort();
			await tx.done.catch(() => undefined);
			throw new LibraryError("not-found", "No such document.");
		}
		const next = change(meta);
		// A change that keeps the record as it is writes nothing.
		if (next !== meta) await tx.store.put(next);
		await tx.done;
		return next;
	};

	return {
		async addDocument(input) {
			const checked = validateDocument(input.document);
			if (!checked.ok) {
				throw new LibraryError("invalid-document", checked.error);
			}
			const title = capTitle(input.title.trim());
			if (title === "") {
				throw new LibraryError("invalid-title", "A document needs a title.");
			}
			checkLanguage(input.language);
			// Hash before the transaction opens: a transaction closes if it waits on anything else.
			const contentHash = await hashDocument(checked.document);
			const db = await database();
			const tx = db.transaction(["documents", "contents", "meta"], "readwrite");
			const stamp = await signedInStamp(tx.objectStore("meta"));
			const existing = await tx
				.objectStore("documents")
				.index("byHash")
				.get(contentHash);
			if (isMeta(existing) && existing.awaitingText === true) {
				// The account's copy, still awaited here: this import is its text.
				const {
					awaitingText: _awaited,
					textGone: _gone,
					newerFormat: _newer,
					...meta
				} = existing;
				await tx.objectStore("documents").put(meta);
				await tx
					.objectStore("contents")
					.put({ id: meta.id, document: checked.document });
				await tx.done;
				return { meta, duplicate: true };
			}
			if (isMeta(existing)) {
				await tx.done;
				return { meta: existing, duplicate: true };
			}
			const source = input.source ?? "own";
			const resume =
				input.resume &&
				isPosition(input.resume.position) &&
				isNumber(input.resume.progress) &&
				isNumber(input.resume.readAt)
					? input.resume
					: undefined;
			const meta: DocumentMeta = {
				id: newId(),
				title,
				titleChangedAt: 0,
				language: input.language,
				languageOverride: null,
				languageOverrideChangedAt: 0,
				contentHash,
				source,
				sourceUrl: input.sourceUrl ?? null,
				position: resume?.position ?? { block: 0, offset: 0 },
				positionChangedAt: resume?.readAt ?? 0,
				progress: resume ? Math.min(1, Math.max(0, resume.progress)) : 0,
				createdAt: isNumber(input.createdAt) ? input.createdAt : now(),
				lastReadAt: resume?.readAt ?? null,
				// A stranger wrote a Share Link's text: Sync leaves it alone until the reader says so.
				deviceOnly: source === "share",
				deviceOnlyChangedAt: 0,
				holdUntil: now() + IMPORT_HOLD_MS,
				sync: { pending: false, remoteId: null },
				...stamp,
			};
			await tx.objectStore("documents").put(meta);
			await tx
				.objectStore("contents")
				.put({ id: meta.id, document: checked.document });
			await tx.done;
			return { meta, duplicate: false };
		},

		async list() {
			const db = await database();
			const all = await db.getAll("documents");
			return all
				.filter(isMeta)
				.sort(
					(a, b) =>
						recency(b) - recency(a) ||
						b.createdAt - a.createdAt ||
						a.id.localeCompare(b.id),
				);
		},

		async get(id) {
			const db = await database();
			const meta = await db.get("documents", id);
			return isMeta(meta) ? meta : null;
		},

		async load(id) {
			const db = await database();
			const tx = db.transaction(["documents", "contents"], "readonly");
			const [meta, content] = await Promise.all([
				tx.objectStore("documents").get(id),
				tx.objectStore("contents").get(id),
			]);
			await tx.done;
			if (!isMeta(meta) || !isRecord(content)) return null;
			const checked = validateDocument(content.document);
			if (!checked.ok) return null;
			return {
				meta: {
					...meta,
					position: clampPosition(meta.position, checked.document),
				},
				document: checked.document,
			};
		},

		async rename(id, title) {
			const trimmed = capTitle(title.trim());
			if (trimmed === "") {
				throw new LibraryError("invalid-title", "A document needs a title.");
			}
			const at = now();
			return update(id, (meta) =>
				// The same value at a later time would beat a real change made elsewhere.
				meta.title === trimmed
					? meta
					: { ...meta, title: trimmed, titleChangedAt: at },
			);
		},

		async setLanguageOverride(id, language) {
			if (language !== null) checkLanguage(language);
			const at = now();
			return update(id, (meta) =>
				meta.languageOverride === language
					? meta
					: {
							...meta,
							languageOverride: language,
							languageOverrideChangedAt: at,
						},
			);
		},

		async savePosition(given, position, progress, contentHash, options) {
			if (!isPosition(position) || !isNumber(progress)) {
				throw new LibraryError("invalid-argument", "Not a Position.");
			}
			const clock = now();
			const db = await database();
			const tx = db.transaction(["documents", "meta"], "readwrite");
			const documents = tx.objectStore("documents");
			const meta = await openedAs(tx, given, contentHash);
			if (meta === undefined) {
				tx.abort();
				await tx.done.catch(() => undefined);
				throw new LibraryError("not-found", "No such document.");
			}
			const kept = options?.readAt;
			if (kept !== undefined && meta.positionChangedAt >= kept) {
				await tx.done;
				return;
			}
			// A read is always later than the last one, so a clock behind the time a Position
			// came with from another device cannot lose this read on the next sync.
			const readAt = Math.max(clock, meta.positionChangedAt + 1);
			await documents.put({
				...meta,
				position,
				progress: Math.min(1, Math.max(0, progress)),
				positionChangedAt: readAt,
				lastReadAt: readAt,
			});
			await tx.done;
		},

		async setTextSpeed(given, wpm, contentHash, options) {
			if (wpm !== null && !isTextSpeed(wpm)) {
				throw new LibraryError("invalid-argument", "Not a reading speed.");
			}
			const kept = options?.changedAt;
			const db = await database();
			const tx = db.transaction(["documents", "meta"], "readwrite");
			const meta = await openedAs(tx, given, contentHash);
			if (meta === undefined) {
				tx.abort();
				await tx.done.catch(() => undefined);
				throw new LibraryError("not-found", "No such document.");
			}
			// The same speed at a later time would beat a real change made elsewhere, and a change
			// recovered from a page that went away loses to a later one the Library already holds.
			// So does an edit another tab wrote after a later one there: a stored time later than
			// this edit's, and not in the future, wins.
			const held = meta.wpmChangedAt ?? 0;
			const recovered = options?.recovered === true && kept !== undefined;
			const later =
				kept !== undefined &&
				(recovered ? held >= kept : held > kept && held <= now());
			if (textSpeed(meta) === wpm || later) {
				await tx.done;
				return meta;
			}
			// A change the reader makes here is always later than the last one, whatever the clocks
			// say: a time from a device whose clock runs ahead would otherwise win over every change
			// made here until this clock caught up. It is a whole millisecond no later than the
			// last Date, so a clock with a fraction, or a time at the limit, never stops Sync.
			const at = recovered
				? kept
				: speedTimeAt(Math.max(kept ?? now(), held + 1));
			const next: DocumentMeta = { ...meta, wpm, wpmChangedAt: at };
			await tx.objectStore("documents").put(next);
			await tx.done;
			return next;
		},

		async setDeviceOnly(id, deviceOnly) {
			const at = now();
			const db = await database();
			const tx = db.transaction(["documents", "meta"], "readwrite");
			const documents = tx.objectStore("documents");
			const meta = await documents.get(id);
			if (!isMeta(meta)) {
				tx.abort();
				await tx.done.catch(() => undefined);
				throw new LibraryError("not-found", "No such document.");
			}
			// A later time on an unchanged setting would revive a document deleted elsewhere.
			if (meta.deviceOnly === deviceOnly) {
				await tx.done;
				return meta;
			}
			const by = (await signedInStamp(tx.objectStore("meta"))).owner;
			const { deviceOnlyBy: _before, ...rest } = meta;
			const next: DocumentMeta = {
				...rest,
				deviceOnly,
				deviceOnlyChangedAt: at,
				...(by === undefined ? {} : { deviceOnlyBy: by }),
			};
			await documents.put(next);
			await tx.done;
			return next;
		},

		async applyRemotePosition(id, remote) {
			const { position, progress, positionChangedAt } = remote;
			if (
				!isPosition(position) ||
				!isNumber(progress) ||
				progress < 0 ||
				progress > 1 ||
				!isNumber(positionChangedAt)
			) {
				throw new LibraryError("invalid-argument", "Not a Position.");
			}
			const theirs = { position, progress };
			let taken = false;
			await update(id, (meta) => {
				const kept = pickLatest(
					{
						value: { position: meta.position, progress: meta.progress },
						at: meta.positionChangedAt,
					},
					{ value: theirs, at: positionChangedAt },
				);
				if (kept.value !== theirs) return meta;
				taken = true;
				return {
					...meta,
					position,
					progress,
					positionChangedAt,
					// A copy never read anywhere (time 0) does not make this one look read.
					lastReadAt:
						positionChangedAt > 0
							? Math.max(meta.lastReadAt ?? 0, positionChangedAt)
							: meta.lastReadAt,
				};
			});
			return taken;
		},

		async deleteDocument(id, contentHash) {
			const db = await database();
			const tx = db.transaction(
				["documents", "contents", "sessions", "tombstones", "meta"],
				"readwrite",
			);
			const meta = await tx.objectStore("documents").get(id);
			if (
				!isMeta(meta) ||
				(contentHash !== undefined && meta.contentHash !== contentHash)
			) {
				tx.abort();
				await tx.done.catch(() => undefined);
				throw new LibraryError("not-found", "No such document.");
			}
			const content = await tx.objectStore("contents").get(id);
			// Its Sessions keep the language it is read in now, so leaving takes nothing back. The
			// time lets Sync keep it over a copy from before the delete.
			const language = languageReadIn(meta);
			const rewrittenAt = now();
			let cursor = await tx.objectStore("sessions").openCursor();
			while (cursor) {
				const session = cursor.value;
				if (
					isSession(session) &&
					session.documentId === id &&
					(session.language ?? null) !== language
				) {
					const { language: _recorded, ...rest } = session;
					await cursor.update({
						...rest,
						...(language === null ? {} : { language }),
						languageChangedAt: rewrittenAt,
					});
				}
				cursor = await cursor.continue();
			}
			await tx.objectStore("documents").delete(id);
			await tx.objectStore("contents").delete(id);
			const stamp = await signedInStamp(tx.objectStore("meta"));
			const deletedAt = now();
			// An entry whose text is gone leaves this device only: by now another device may have
			// put the document back in the account, which this delete is not about (security
			// review of ticket 56, M1).
			if (meta.textGone !== true)
				await tx.objectStore("tombstones").put({
					id,
					kind: "document",
					contentHash: meta.contentHash,
					deletedAt,
					undoUntil: deletedAt + UNDO_MS,
					...stamp,
				});
			const current = await tx.objectStore("meta").get(CURRENT_KEY);
			if (current?.value === id)
				await tx.objectStore("meta").delete(CURRENT_KEY);
			await tx.done;
			return { meta, content, deletedAt };
		},

		async restoreDocument(removed) {
			const db = await database();
			const tx = db.transaction(
				["documents", "contents", "tombstones"],
				"readwrite",
			);
			const twin = await tx
				.objectStore("documents")
				.index("byHash")
				.get(removed.meta.contentHash);
			if (isMeta(twin) && twin.id !== removed.meta.id) {
				await tx.done;
				return false;
			}
			const textHere = isMeta(twin) && twin.awaitingText !== true;
			// The delete may be in the account already, whose copy of it nothing takes back: this
			// time, later than the delete, is what keeps the document (security review of 55, H1).
			await tx.objectStore("documents").put({
				// Listed again from the account meanwhile: what changed last on either copy stays.
				...(isMeta(twin) && (textHere || !removed.content)
					? twin
					: removed.meta),
				...(isMeta(twin)
					? {
							...mergeDocument(syncFields(twin), syncFields(removed.meta)),
						}
					: {}),
				revivedAt: Math.max(now(), removed.deletedAt + 1),
			});
			if (removed.content && !textHere)
				await tx.objectStore("contents").put(removed.content);
			await tx.objectStore("tombstones").delete(removed.meta.id);
			await tx.done;
			return true;
		},

		async tombstones() {
			const db = await database();
			return db.getAll("tombstones");
		},

		async currentId() {
			const db = await database();
			const record = await db.get("meta", CURRENT_KEY);
			if (typeof record?.value !== "string") return null;
			return isMeta(await db.get("documents", record.value))
				? record.value
				: null;
		},

		async setCurrent(given, contentHash) {
			const db = await database();
			const tx = db.transaction(["documents", "meta"], "readwrite");
			const id =
				given === null || contentHash === undefined
					? given
					: ((await openedAs(tx, given, contentHash))?.id ?? null);
			if (id === null) await tx.objectStore("meta").delete(CURRENT_KEY);
			else await tx.objectStore("meta").put({ key: CURRENT_KEY, value: id });
			await tx.done;
			return id;
		},

		async setSetting(key, value, options) {
			if (key === "") {
				throw new LibraryError("invalid-argument", "A setting needs a name.");
			}
			const db = await database();
			const tx = db.transaction(["settings", "meta"], "readwrite");
			const stamp = options?.unowned
				? {}
				: await signedInStamp(tx.objectStore("meta"));
			await tx.objectStore("settings").put({
				key,
				value,
				changedAt: now(),
				...stamp,
			});
			await tx.done;
		},

		async reviseSetting(key, value, changedAt) {
			const db = await database();
			const tx = db.transaction("settings", "readwrite");
			const held = await tx.store.get(key);
			if (held !== undefined && held.changedAt < changedAt)
				await tx.store.put({ ...held, value, changedAt });
			await tx.done;
		},

		async settings() {
			const db = await database();
			const all = await db.getAll("settings");
			return Object.fromEntries(
				all.map(({ key, value, changedAt }) => [key, { value, changedAt }]),
			);
		},

		async setDailyGoal({ minutes, effectiveDate }) {
			if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
				throw new LibraryError(
					"invalid-argument",
					"A Daily Goal is 1 to 1440 minutes.",
				);
			}
			checkDate(effectiveDate);
			const db = await database();
			const tx = db.transaction(["dailyGoalChanges", "meta"], "readwrite");
			const stamp = await signedInStamp(tx.objectStore("meta"));
			const change: DailyGoalChange = {
				id: newId(),
				minutes,
				effectiveDate,
				changedAt: now(),
				...stamp,
			};
			await tx.objectStore("dailyGoalChanges").put(change);
			await tx.done;
			return change;
		},

		async dailyGoalChanges() {
			const db = await database();
			const all = await db.getAll("dailyGoalChanges");
			return all.sort(
				(a, b) =>
					a.effectiveDate.localeCompare(b.effectiveDate) ||
					a.changedAt - b.changedAt,
			);
		},

		async addSession(session) {
			const stored: StoredSession = { ...session, id: newId() };
			if (!isSession(stored)) {
				throw new LibraryError("invalid-argument", "Not a Session.");
			}
			const db = await database();
			const tx = db.transaction(["documents", "sessions", "meta"], "readwrite");
			const stamp = await signedInStamp(tx.objectStore("meta"));
			Object.assign(stored, stamp);
			const documentId = stored.documentId;
			const meta =
				documentId === null
					? undefined
					: await tx.objectStore("documents").get(documentId);
			delete stored.language;
			if (isMeta(meta)) {
				// Read while kept on this device only: the Session stays here for good.
				if (meta.deviceOnly) stored.localOnly = true;
				// The language it is read in, recorded again if the document is deleted.
				const language = languageReadIn(meta);
				if (language !== null) stored.language = language;
			}
			await tx.objectStore("sessions").put(stored);
			await tx.done;
			return stored;
		},

		async sessions() {
			const db = await database();
			const all = await db.getAllFromIndex("sessions", "byStartedAt");
			return all.filter(isSession);
		},

		async addTrainingResult(result) {
			const db = await database();
			const tx = db.transaction(["trainingResults", "meta"], "readwrite");
			const stamp = await signedInStamp(tx.objectStore("meta"));
			const stored: TrainingResult = {
				id: newId(),
				kind: result.kind,
				completedAt: now(),
				scores: result.scores,
				...stamp,
			};
			await tx.objectStore("trainingResults").put(stored);
			await tx.done;
			return stored;
		},

		async trainingResults() {
			const db = await database();
			return db.getAllFromIndex("trainingResults", "byCompletedAt");
		},

		async setSignedIn(account, at = now()) {
			const db = await database();
			const tx = db.transaction("meta", "readwrite");
			const store = tx.objectStore("meta");
			const held = await store.get(SIGNED_IN_KEY);
			const heldAt = held?.at;
			// A reading older than the one held (a slow answer, another tab's) changes nothing. One
			// held from the future is stale: the clock was put back since.
			if (!isNumber(heldAt) || heldAt <= at || heldAt > now()) {
				await store.put({ key: SIGNED_IN_KEY, value: account, at });
				// A new sign-in. The same Account read again may only be a tab that has not heard.
				if (account !== null && held?.value !== account)
					await store.delete(SIGN_OUT_KEY);
			}
			if (account !== null) {
				const seen = await store.get(ACCOUNTS_KEY);
				const accounts = Array.isArray(seen?.value)
					? seen.value.filter(
							(each): each is string => typeof each === "string",
						)
					: [];
				if (!accounts.includes(account))
					await store.put({ key: ACCOUNTS_KEY, value: [...accounts, account] });
			}
			await tx.done;
		},

		async accountsSeen() {
			const db = await database();
			return accountsIn(await db.get("meta", ACCOUNTS_KEY));
		},

		async settingsWithOwners() {
			const db = await database();
			const tx = db.transaction(["settings", "meta"], "readonly");
			const meta = tx.objectStore("meta");
			const [all, signedIn, seen] = await Promise.all([
				tx.objectStore("settings").getAll(),
				signedInStamp(meta),
				meta.get(ACCOUNTS_KEY),
			]);
			await tx.done;
			return {
				signedIn: signedIn.owner ?? null,
				accountsSeen: accountsIn(seen),
				settings: Object.fromEntries(
					all.map(({ key, ...entry }) => [key, settingEntry(entry)]),
				),
			};
		},

		async syncRecords() {
			const db = await database();
			const tx = db.transaction(
				[
					"documents",
					"tombstones",
					"sessions",
					"settings",
					"dailyGoalChanges",
					"trainingResults",
					"meta",
				],
				"readonly",
			);
			const [
				documents,
				tombstones,
				sessions,
				settings,
				goals,
				training,
				removals,
			] = await Promise.all([
				tx.objectStore("documents").getAll(),
				tx.objectStore("tombstones").getAll(),
				tx.objectStore("sessions").getAll(),
				tx.objectStore("settings").getAll(),
				tx.objectStore("dailyGoalChanges").getAll(),
				tx.objectStore("trainingResults").getAll(),
				removalsIn(tx.objectStore("meta")),
			]);
			await tx.done;
			return {
				removals,
				documents: documents.filter(isMeta),
				tombstones,
				sessions: sessions.filter(isSession),
				settings: Object.fromEntries(
					settings.map(({ key, ...entry }) => [key, settingEntry(entry)]),
				),
				dailyGoalChanges: goals,
				trainingResults: training,
			};
		},

		async applySync(writes, removals) {
			if (writes.length === 0) return;
			const db = await database();
			const tx = db.transaction(
				[
					"documents",
					"contents",
					"sessions",
					"tombstones",
					"settings",
					"dailyGoalChanges",
					"trainingResults",
					"meta",
				],
				"readwrite",
			);
			const documents = tx.objectStore("documents");
			const contents = tx.objectStore("contents");
			const sessions = tx.objectStore("sessions");
			const meta = tx.objectStore("meta");

			if (
				(await signingOut(meta, now())) ||
				(removals !== undefined && removals !== (await removalsIn(meta)))
			) {
				tx.abort();
				await tx.done.catch(() => undefined);
				throw new LibraryError(
					"signing-out",
					"The synced Library was removed from this device.",
				);
			}
			const account = (await meta.get(SIGNED_IN_KEY))?.value;

			/** Rewrites every Session of document `from` through `change`. */
			const moveSessions = async (
				from: string,
				change: (session: StoredSession) => StoredSession,
			) => {
				let cursor = await sessions.openCursor();
				while (cursor) {
					const session = cursor.value;
					if (isSession(session) && session.documentId === from) {
						const next = change(session);
						if (next !== session) await cursor.update(next);
					}
					cursor = await cursor.continue();
				}
			};

			for (const write of writes) {
				switch (write.kind) {
					case "add-document": {
						const theirs = write.document;
						// Listed and deleted by another tab since this merge read the Library.
						const deleted = await tx.objectStore("tombstones").get(theirs.id);
						const taken =
							(deleted !== undefined &&
								(deleted.owner === undefined || deleted.owner === account)) ||
							(await documents.get(theirs.id)) !== undefined ||
							(await documents.index("byHash").get(theirs.contentHash)) !==
								undefined;
						if (!taken)
							await documents.put({
								...fromAccount(theirs, now()),
								awaitingText: true,
							});
						break;
					}
					case "update-document": {
						const held = await documents.get(write.document.id);
						if (!isMeta(held)) break;
						// The pass merged from what the Library held when it read it. A change the
						// reader made since is later, so merging with what is held now keeps it. A copy
						// that replaces this one is not merged: the reader kept theirs out of the account.
						const theirs =
							!write.replace && held.contentHash === write.document.contentHash
								? mergeDocument(
										believedHere(syncFields(held), now()),
										write.document,
									)
								: write.document;
						const { wpm: _wpm, wpmChangedAt: _wpmAt, ...rest } = held;
						await documents.put({
							...rest,
							title: theirs.title,
							titleChangedAt: theirs.titleChangedAt,
							languageOverride: theirs.languageOverride,
							languageOverrideChangedAt: theirs.languageOverrideChangedAt,
							position: theirs.position,
							progress: theirs.progress,
							positionChangedAt: theirs.positionChangedAt,
							// The merged speed: none when neither copy ever had one.
							...textSpeedFields(theirs.wpm, theirs.wpmChangedAt),
							lastReadAt:
								theirs.positionChangedAt > 0
									? Math.max(held.lastReadAt ?? 0, theirs.positionChangedAt)
									: held.lastReadAt,
						});
						break;
					}
					case "rekey-document": {
						const held = await documents.get(write.from);
						if (!isMeta(held) || write.from === write.to) break;
						if (isMeta(await documents.get(write.to))) break;
						const content = await contents.get(write.from);
						await documents.delete(write.from);
						// Its new ID was never deleted.
						const { revivedAt: _revived, ...rest } = held;
						await documents.put({ ...rest, id: write.to });
						if (content) {
							await contents.delete(write.from);
							await contents.put({ ...content, id: write.to });
						}
						await moveSessions(write.from, (session) => ({
							...session,
							documentId: write.to,
						}));
						const current = await meta.get(CURRENT_KEY);
						if (current?.value === write.from)
							await meta.put({ key: CURRENT_KEY, value: write.to });
						await meta.put({ key: movedKey(write.from), value: write.to });
						break;
					}
					case "remove-document": {
						const held = await documents.get(write.id);
						// Kept on this device only since the merge read it: it stays.
						if (!isMeta(held) || held.deviceOnly) break;
						// As a delete here: its Sessions keep the language it was read in.
						const language = languageReadIn(held);
						const rewrittenAt = now();
						await moveSessions(write.id, (session) => {
							if ((session.language ?? null) === language) return session;
							const { language: _recorded, ...rest } = session;
							return {
								...rest,
								...(language === null ? {} : { language }),
								languageChangedAt: rewrittenAt,
							};
						});
						await documents.delete(write.id);
						await contents.delete(write.id);
						const current = await meta.get(CURRENT_KEY);
						if (current?.value === write.id) await meta.delete(CURRENT_KEY);
						break;
					}
					case "set-device-only": {
						const held = await documents.get(write.id);
						if (!isMeta(held)) break;
						const { deviceOnlyBy: _before, ...rest } = held;
						await documents.put({
							...rest,
							deviceOnly: true,
							deviceOnlyChangedAt: write.at,
							...(write.by === undefined ? {} : { deviceOnlyBy: write.by }),
						});
						break;
					}
					case "text-gone": {
						const held = await documents.get(write.id);
						if (!isMeta(held) || held.awaitingText !== true) break;
						const { textGone: _before, ...rest } = held;
						await documents.put(
							write.gone ? { ...rest, textGone: true } : rest,
						);
						break;
					}
					case "drop-tombstone":
						await tx.objectStore("tombstones").delete(write.id);
						break;
					case "put-session":
						if (isSession(write.session)) await sessions.put(write.session);
						break;
					case "put-setting":
						await tx.objectStore("settings").put({
							key: write.key,
							...settingEntry(write.entry),
						});
						break;
					case "put-goal-change":
						await tx.objectStore("dailyGoalChanges").put(write.change);
						break;
					case "put-training-result":
						await tx.objectStore("trainingResults").put(write.result);
						break;
					case "own": {
						const owner = write.account;
						for (const id of write.documents) {
							const held = await documents.get(id);
							if (isMeta(held)) await documents.put({ ...held, owner });
						}
						for (const id of write.sessions) {
							const held = await sessions.get(id);
							if (isSession(held)) await sessions.put({ ...held, owner });
						}
						const goals = tx.objectStore("dailyGoalChanges");
						for (const id of write.dailyGoalChanges) {
							const held = await goals.get(id);
							if (held) await goals.put({ ...held, owner });
						}
						const results = tx.objectStore("trainingResults");
						for (const id of write.trainingResults) {
							const held = await results.get(id);
							if (held) await results.put({ ...held, owner });
						}
						break;
					}
				}
			}
			await tx.done;
		},

		async receiveDocument(record, document, owner) {
			const checked = validateDocument(document);
			if (!checked.ok) return false;
			// Hash before the transaction opens: a transaction closes if it waits on anything else.
			if ((await hashDocument(checked.document)) !== record.contentHash)
				return false;
			const db = await database();
			const tx = db.transaction(["documents", "contents", "meta"], "readwrite");
			const documents = tx.objectStore("documents");
			const held = await documents.get(record.id);
			if (
				!isMeta(held) ||
				held.awaitingText !== true ||
				held.contentHash !== record.contentHash ||
				(held.owner !== undefined && held.owner !== owner) ||
				(await signingOut(tx.objectStore("meta"), now()))
			) {
				await tx.done;
				return false;
			}
			// Whatever changed on the record while its text was on its way stays.
			const {
				awaitingText: _awaited,
				textGone: _gone,
				newerFormat: _newer,
				...meta
			} = held;
			await documents.put({ ...meta, ...ownedBy(held.owner ?? owner) });
			await tx
				.objectStore("contents")
				.put({ id: meta.id, document: checked.document });
			await tx.done;
			return true;
		},

		async beginSignOut() {
			const db = await database();
			await db.put("meta", { key: SIGN_OUT_KEY, value: now() });
		},

		async endSignOut() {
			const db = await database();
			await db.delete("meta", SIGN_OUT_KEY);
		},

		async removeSynced(account, expected) {
			const db = await database();
			const tx = db.transaction(
				["documents", "contents", "sessions", "meta"],
				"readwrite",
			);
			const documents = tx.objectStore("documents");
			const sessions = tx.objectStore("sessions");
			const meta = tx.objectStore("meta");
			// A pass that read the Library before this one's removal applies nothing after it.
			await meta.put({
				key: REMOVALS_KEY,
				value: (await removalsIn(meta)) + 1,
			});
			const current = (await meta.get(CURRENT_KEY))?.value;
			let removed = 0;
			for (const wanted of expected.documents) {
				const held = await documents.get(wanted.id);
				if (
					!isMeta(held) ||
					held.owner !== account ||
					held.deviceOnly ||
					// As it was read for Sync, its title cut to what the account takes.
					canonicalJson({
						...syncFields(held),
						title: capTitle(held.title),
					}) !== canonicalJson(syncFields(wanted))
				)
					continue;
				await documents.delete(held.id);
				await tx.objectStore("contents").delete(held.id);
				if (current === held.id) await meta.delete(CURRENT_KEY);
				removed++;
			}
			const sessionFields = (each: SyncSession | StoredSession) =>
				canonicalJson({
					id: each.id,
					documentId: each.documentId,
					startedAt: each.startedAt,
					activeMs: each.activeMs,
					wordsRead: each.wordsRead,
					wpm: each.wpm,
					finished: each.finished === true,
				});
			for (const wanted of expected.sessions) {
				const held = await sessions.get(wanted.id);
				if (
					!isSession(held) ||
					held.owner !== account ||
					held.localOnly === true ||
					sessionFields(held) !== sessionFields(wanted)
				)
					continue;
				await sessions.delete(held.id);
			}
			await tx.done;
			return removed;
		},

		async markNewerFormat(id, version) {
			const db = await database();
			const tx = db.transaction("documents", "readwrite");
			const held = await tx.objectStore("documents").get(id);
			if (isMeta(held) && held.awaitingText === true)
				await tx
					.objectStore("documents")
					.put({ ...held, newerFormat: version });
			await tx.done;
		},

		async backupSnapshot() {
			const db = await database();
			const tx = db.transaction(
				[
					"documents",
					"contents",
					"sessions",
					"trainingResults",
					"settings",
					"dailyGoalChanges",
				],
				"readonly",
			);
			const [metas, contents, sessions, results, settings, goals] =
				await Promise.all([
					tx.objectStore("documents").getAll(),
					tx.objectStore("contents").getAll(),
					tx.objectStore("sessions").index("byStartedAt").getAll(),
					tx.objectStore("trainingResults").index("byCompletedAt").getAll(),
					tx.objectStore("settings").getAll(),
					tx.objectStore("dailyGoalChanges").getAll(),
				]);
			await tx.done;
			const texts = new Map(
				contents.filter(isRecord).map((each) => [each.id, each.document]),
			);
			const documents: LibrarySnapshot["documents"] = [];
			let skipped = 0;
			for (const meta of metas.sort((a, b) => a.id.localeCompare(b.id))) {
				// Still on its way from the account, which holds it: nothing to back up yet.
				if (isMeta(meta) && meta.awaitingText === true) continue;
				const checked = isMeta(meta)
					? validateDocument(texts.get(meta.id))
					: null;
				if (!isMeta(meta) || !checked?.ok) {
					skipped += 1;
					continue;
				}
				documents.push({
					meta: {
						...meta,
						position: clampPosition(meta.position, checked.document),
					},
					document: checked.document,
				});
			}
			return {
				documents,
				skipped,
				sessions: sessions.filter(isSession),
				trainingResults: results,
				settings: Object.fromEntries(
					settings.map(({ key, value, changedAt }) => [
						key,
						{ value, changedAt },
					]),
				),
				dailyGoalChanges: goals.sort(
					(a, b) =>
						a.effectiveDate.localeCompare(b.effectiveDate) ||
						a.changedAt - b.changedAt,
				),
			};
		},

		async restore(build) {
			const db = await database();
			const tx = db.transaction(
				[
					"documents",
					"contents",
					"sessions",
					"trainingResults",
					"settings",
					"dailyGoalChanges",
					"tombstones",
				],
				"readwrite",
			);
			try {
				const [
					metas,
					documentIds,
					contentIds,
					tombstoneIds,
					sessions,
					results,
					settings,
					goals,
				] = await Promise.all([
					tx.objectStore("documents").getAll(),
					tx.objectStore("documents").getAllKeys(),
					tx.objectStore("contents").getAllKeys(),
					tx.objectStore("tombstones").getAllKeys(),
					tx.objectStore("sessions").getAll(),
					tx.objectStore("trainingResults").getAll(),
					tx.objectStore("settings").getAll(),
					tx.objectStore("dailyGoalChanges").getAll(),
				]);
				const plan = build({
					documents: metas.filter(isMeta),
					takenIds: new Set([...documentIds, ...contentIds, ...tombstoneIds]),
					sessions: sessions.filter(isSession),
					settings: Object.fromEntries(
						settings.map(({ key, value, changedAt }) => [
							key,
							{ value, changedAt },
						]),
					),
					dailyGoalChanges: goals,
					trainingResults: results,
				});
				for (const { meta, document } of plan.documents) {
					if (!isMeta(meta)) {
						throw new LibraryError("invalid-argument", "Not a document.");
					}
					if (document !== undefined && !validateDocument(document).ok) {
						throw new LibraryError("invalid-document", "Not a Document.");
					}
				}
				for (const session of plan.sessions) {
					if (!isSession(session)) {
						throw new LibraryError("invalid-argument", "Not a Session.");
					}
				}
				const writes: Promise<unknown>[] = [];
				// A document new to this Library is an import: it waits before Sync sends it.
				const holdUntil = now() + IMPORT_HOLD_MS;
				for (const { meta, document } of plan.documents) {
					writes.push(
						tx
							.objectStore("documents")
							.put(document === undefined ? meta : { ...meta, holdUntil }),
					);
					if (document !== undefined) {
						writes.push(
							tx.objectStore("contents").put({ id: meta.id, document }),
						);
					}
				}
				for (const session of plan.sessions) {
					writes.push(tx.objectStore("sessions").put(session));
				}
				for (const { key, entry } of plan.settings) {
					writes.push(
						tx.objectStore("settings").put({
							key,
							value: entry.value,
							changedAt: entry.changedAt,
						}),
					);
				}
				for (const change of plan.dailyGoalChanges) {
					writes.push(tx.objectStore("dailyGoalChanges").put(change));
				}
				for (const result of plan.trainingResults) {
					writes.push(tx.objectStore("trainingResults").put(result));
				}
				await Promise.all(writes);
				await tx.done;
			} catch (error) {
				try {
					tx.abort();
				} catch {
					// already finished or aborted
				}
				await tx.done.catch(() => undefined);
				throw error;
			}
		},

		close() {
			const pending = connection;
			connection = undefined;
			pending?.then(
				(db) => db.close(),
				() => undefined,
			);
		},
	};
}
