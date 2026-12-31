import type { Position } from "@speeedy/contracts";

/**
 * The records Sync merges. Every time is epoch milliseconds from the clock of the device
 * that made the change; clock skew is accepted (ticket 49). The Library's own records
 * (`app/src/lib/library/store.ts`) satisfy these shapes structurally, extra fields included.
 */

/** A value and the time it was set, for last-write-wins. */
export type Stamped<T> = { value: T; at: number };

/** What the server keeps about a document, besides its text. */
export type SyncDocument = {
	id: string;
	/** The structural hash of the text. Same-hash documents merge. */
	contentHash: string;
	/** The language the parser detected. */
	language: string;
	title: string;
	/** 0 until the reader renames it. */
	titleChangedAt: number;
	languageOverride: string | null;
	/** 0 until the reader overrides it. */
	languageOverrideChangedAt: number;
	position: Position;
	/** The share of the text before `position`, 0 to 1. It travels with the Position. */
	progress: number;
	/** The local time of the read that made `position`. 0 until it is first read. */
	positionChangedAt: number;
	/**
	 * The text's own speed (Text Speed) in words per minute; null when the reader cleared it,
	 * so the text follows the Usual Speed again. Left out, with `wpmChangedAt`, while it never
	 * changed, and by an app from before Text Speeds: the merge reads that as never set.
	 */
	wpm?: number | null;
	/** When `wpm` last changed. Present exactly when `wpm` is. */
	wpmChangedAt?: number;
};

/** A document as the device holds it. */
export type DeviceDocument = SyncDocument & {
	/** "Keep on this device only": nothing about it leaves the device. */
	deviceOnly: boolean;
	/** When `deviceOnly` last changed. 0 when the reader never changed it. */
	deviceOnlyChangedAt: number;
	/**
	 * The Account signed in when `deviceOnly` last changed; none signed out. Keeping a document
	 * on this device only acts as a delete in the account only when the Account that owns it
	 * set it, so another reader of this device cannot delete it there.
	 */
	deviceOnlyBy?: string;
	/** The Account signed in when it was imported or first synced here. */
	owner?: string;
	/**
	 * When Undo last brought it back. Later than the delete, it beats that delete wherever it
	 * has got to, as turning "Keep on this device only" off later does. Never sent.
	 */
	revivedAt?: number;
	/**
	 * A new import stays off Sync until then, so the reader can still keep it on this device
	 * only. A pass the page sends as it goes away takes it anyway.
	 */
	holdUntil?: number;
	/**
	 * Listed here from the account, its text not downloaded yet (ticket 55). This device cannot
	 * upload it: only the account can bring the text.
	 */
	awaitingText?: true;
	/**
	 * Set by Sync on a document `awaitingText` whose text the account no longer holds (its
	 * server copy was wiped before the text arrived). Cleared if the account gets it back.
	 */
	textGone?: true;
};

/** A deleted document. On the server it is kept for the life of the Account. */
export type SyncTombstone = {
	id: string;
	contentHash: string;
	deletedAt: number;
	/**
	 * On a device only: the Account signed in when it was deleted there, none signed out. It
	 * goes to that Account alone; one made signed out goes to whoever signs in.
	 */
	owner?: string;
	/**
	 * On a device only: until when the reader can undo it there. Every pass leaves it until
	 * then, except the one the page sends as it goes away.
	 */
	undoUntil?: number;
};

export type SyncSession = {
	/** The Account signed in when it was made, or that first synced it here. */
	owner?: string;
	id: string;
	documentId: string | null;
	date: string;
	startedAt: number;
	activeMs: number;
	wordsRead: number;
	wpm: number;
	/** Playback reached the document's last word. Once any copy says so, it stays so. */
	finished?: true;
	/**
	 * Set by the Library on a Session recorded while its document was kept on this device
	 * only. Such a Session never leaves the device, whatever later happens to the document.
	 */
	localOnly?: true;
	/**
	 * The primary language its document was read in (`en`), never `und`. It never sways which
	 * copy wins. When copies disagree the merge keeps the one a delete rewrote last, then the
	 * alphabetically later one.
	 */
	language?: string;
	/**
	 * When deleting its document last rewrote `language` (to none, for `und`). Recorded on
	 * that rewrite only, so a copy from before the delete never brings the older one back.
	 */
	languageChangedAt?: number;
};

export type SettingEntry = {
	value: unknown;
	changedAt: number;
	/** The Account signed in when it was changed, or that it synced to. Never sent. */
	owner?: string;
	/** Changed signed out and kept on this device only, at the question. Never sent. */
	localOnly?: true;
};

export type DailyGoalChange = {
	/** Kept on this device only, at a First sync the reader answered Keep. Never sent. */
	localOnly?: true;
	/** The Account signed in when it was made, or that first synced it here. */
	owner?: string;
	id: string;
	minutes: number;
	effectiveDate: string;
	changedAt: number;
};

export type TrainingResult = {
	/** Kept on this device only, at a First sync the reader answered Keep. Never sent. */
	localOnly?: true;
	/** The Account signed in when it was made, or that first synced it here. */
	owner?: string;
	id: string;
	kind: string;
	completedAt: number;
	scores: Record<string, number>;
};

type Records = {
	settings: Record<string, SettingEntry>;
	dailyGoalChanges: DailyGoalChange[];
	sessions: SyncSession[];
	trainingResults: TrainingResult[];
};

/** Everything one device holds that Sync looks at. */
export type DeviceState = Records & {
	/** The server generation this device last synced with; null before its first sync. */
	generation: string | null;
	documents: DeviceDocument[];
	/** Deletes not yet confirmed by the server. */
	tombstones: SyncTombstone[];
};

/** Everything the server holds for one Account. */
export type ServerState = Records & {
	/** Changes whenever the server copy is wiped. A device on another one runs First sync. */
	generation: string;
	/** Live documents. */
	documents: SyncDocument[];
	tombstones: SyncTombstone[];
};

/** What a device sends after a merge. Only records the server lacks, or holds an older copy of. */
export type Push = {
	documents: SyncDocument[];
	/** Documents new to the server, whose text must be uploaded. */
	uploads: string[];
	tombstones: SyncTombstone[];
	sessions: SyncSession[];
	settings: Record<string, SettingEntry>;
	dailyGoalChanges: DailyGoalChange[];
	trainingResults: TrainingResult[];
};

/**
 * One change for the device to make to its Library. Apply them in order, after the push is
 * accepted.
 */
export type LocalWrite =
	/** A document from the account. Its text is downloaded afterwards (see `downloads`). */
	| { kind: "add-document"; document: SyncDocument }
	/**
	 * Take the merged synced fields, keeping each field's own change time. With `replace`, the
	 * document is the account's copy and wins whole: what was changed signed out stays out of it.
	 */
	| { kind: "update-document"; document: SyncDocument; replace?: true }
	/** Move a document to the ID its twin has in the account, with the current-document pointer. */
	| { kind: "rekey-document"; from: string; to: string }
	/** Deleted elsewhere. Its Sessions stay. */
	| { kind: "remove-document"; id: string }
	/** `by`: the Account that chose it, which becomes the document's `deviceOnlyBy`. */
	| { kind: "set-device-only"; id: string; at: number; by?: string }
	/**
	 * A document whose text never reached this device: the account no longer holds it either
	 * (`gone`), or holds it again. The device keeps the document and says so.
	 */
	| { kind: "text-gone"; id: string; gone: boolean }
	/** The server has this delete, or never knew the document. */
	| { kind: "drop-tombstone"; id: string }
	| { kind: "put-session"; session: SyncSession }
	| { kind: "put-setting"; key: string; entry: SettingEntry }
	| { kind: "put-goal-change"; change: DailyGoalChange }
	| { kind: "put-training-result"; result: TrainingResult }
	/**
	 * These records are now in `account`'s account: they become its own on this device. Applied
	 * last, after the writes that add them.
	 */
	| {
			kind: "own";
			account: string;
			documents: string[];
			sessions: string[];
			dailyGoalChanges: string[];
			trainingResults: string[];
	  };

/** The answer to First sync's one question, when a device has documents the account lacks. */
export type FirstSyncAnswer = "add" | "keep";

export type SyncInput = {
	device: DeviceState;
	server: ServerState;
	/** The time to stamp changes Sync itself makes, such as marking documents device-only. */
	now: number;
	/** A fresh document ID, for a document uploaded again after a delete elsewhere. */
	newId: () => string;
	firstSyncAnswer?: FirstSyncAnswer;
	/**
	 * The Account signed in. A record another Account owns stays on the device and is never
	 * sent; what reaches this account becomes this Account's (`own`).
	 */
	account?: string;
	/**
	 * Another Account that was signed in on this device before. What was made signed out
	 * belongs to no one yet, so First sync asks before any of it goes up, even to an empty
	 * account; unless the reader answers "add", it stays on this device only.
	 */
	otherAccount?: string;
	/**
	 * The page is going away: new imports and deletes the reader could still undo go up now.
	 */
	sendHeld?: boolean;
	/**
	 * The fixed setting keys that sync; Custom Themes sync under their own keys whatever this
	 * names. Every other setting stays on the device.
	 */
	syncedSettings?: readonly string[];
};

export type SyncResult =
	| {
			status: "question";
			/** "This device has N documents … that aren't in your account". */
			documents: number;
			/**
			 * Only on a device another Account was signed in on: the Sessions, goal changes and
			 * training results made signed out that would go up with the documents.
			 */
			records?: number;
	  }
	| {
			status: "synced";
			/** For the device to keep as its cursor's generation. */
			generation: string;
			/** The device's state once `writes` are applied. */
			device: DeviceState;
			/** The server's state once `push` is applied. */
			server: ServerState;
			writes: LocalWrite[];
			push: Push;
			/** Document IDs whose text to download, newest Position first. */
			downloads: string[];
			/** When the earliest import or delete still held here may go up; null for none. */
			holdEnds: number | null;
	  };

/**
 * The server's answer to a pushed document it will not take: a new document whose text it
 * already holds under `existingId`, or a document whose ID it holds with another text
 * (`existingId` is then the same ID).
 */
export type Refusal = { id: string; existingId: string };
