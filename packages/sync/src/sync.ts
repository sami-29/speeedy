import {
	isDeletedRetypePlace,
	isTextSpeedTime,
	retypePlaceHashOf,
	speedTimeAt,
} from "@speeedy/contracts";
import {
	canonicalJson,
	mergeDocument,
	mergeInsertOnce,
	mergeSession,
	mergeSessions,
	mergeSettings,
	mergeTombstone,
	mergeTombstones,
	textSpeedFields,
} from "./merge.ts";
import { syncedKeys } from "./settings.ts";
import type {
	DeviceDocument,
	DeviceState,
	LocalWrite,
	Push,
	Refusal,
	ServerState,
	SettingEntry,
	SyncDocument,
	SyncInput,
	SyncResult,
	SyncSession,
	SyncTombstone,
} from "./types.ts";
import {
	checkPush,
	isPushableDocument,
	isPushableSetting,
} from "./validate.ts";

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const byId = <T extends { id: string }>(records: Iterable<T>): T[] =>
	[...records].sort((a, b) => compareIds(a.id, b.id));

/** Only the fields that sync. Whatever else the device keeps, such as the source URL, stays. */
export function syncFields(doc: SyncDocument): SyncDocument {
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
		...textSpeedFields(doc.wpm, doc.wpmChangedAt),
	};
}

/**
 * A document of this device as a merge should see it at `now`. A speed time the account would
 * refuse (a fraction, 0 or less, past the last Date) came from an earlier build or a damaged
 * record: it becomes a change made now, so the speed this device shows is kept and goes up,
 * instead of stopping every pass.
 */
export function believedHere<T extends SyncDocument>(doc: T, now: number): T {
	const at = doc.wpmChangedAt;
	return at === undefined || isTextSpeedTime(at)
		? doc
		: { ...doc, wpmChangedAt: speedTimeAt(now) };
}

/** What becomes of one document on this device. */
type Plan =
	| { kind: "device-only" }
	/** A new import inside its hold: left exactly as it is for now. */
	| { kind: "held" }
	| { kind: "removed" }
	| { kind: "merge"; with: SyncDocument }
	| { kind: "rekey"; to: SyncDocument }
	/** New to the account. `again` when the account holds its ID for a delete or another text. */
	| { kind: "unmatched"; again: boolean }
	/**
	 * The account holds its text under an ID another document here has, or one whose delete
	 * here can still be undone: left as it is.
	 */
	| { kind: "duplicate" }
	/**
	 * Its text never reached this device and the account no longer holds it: it cannot go up,
	 * and it stays here, marked gone (ticket 56).
	 */
	| { kind: "text-gone" };

/**
 * One sync of one device with the server: the device's records and the server's in, the
 * writes for the device and the push for the server out. The device applies `writes` once
 * the server accepts `push`; `device` and `server` are the states both then hold.
 */
export function syncDevice(input: SyncInput): SyncResult {
	const { device, server, now } = input;
	const keysThatSync = syncedKeys(input.syncedSettings);
	const localDocs = byId(device.documents);
	// A typing place never leaves for a document this pass does not sync: one kept on this
	// device only, one still held from import, or one no longer here. A delete marker is still
	// sent for a text the account already knows: that is how turning "Keep on this device only"
	// on removes the server's place.
	const localHashes = new Set(localDocs.map((doc) => doc.contentHash));
	/** Texts some document here is syncing this pass. */
	let exposedHashes = new Set<string>();
	// What the account already knows of a hash: a document or a place key. A delete marker for
	// a document the account never held is not sent either, so a device-only text's hash never
	// leaves this device.
	const serverHashes = new Set<string>();
	for (const doc of server.documents) serverHashes.add(doc.contentHash);
	for (const key of Object.keys(server.settings)) {
		const hash = retypePlaceHashOf(key);
		if (hash !== undefined) serverHashes.add(hash);
	}
	const hiddenPlace = (key: string, entry: SettingEntry): boolean => {
		const hash = retypePlaceHashOf(key);
		if (hash === undefined || exposedHashes.has(hash) || !localHashes.has(hash))
			return false;
		if (!isDeletedRetypePlace(entry.value)) return true;
		return !serverHashes.has(hash);
	};
	/** A setting of this device this pass takes: one that syncs, and that a push could carry. */
	const takes = (key: string, entry: SettingEntry) =>
		keysThatSync.has(key) &&
		isPushableSetting(key, entry) &&
		!hiddenPlace(key, entry);
	const firstSync = device.generation !== server.generation;
	const serverLive = new Map(server.documents.map((doc) => [doc.id, doc]));
	const serverDead = new Map(server.tombstones.map((each) => [each.id, each]));
	const known = (id: string) => serverLive.has(id) || serverDead.has(id);
	const { otherAccount } = input;
	/** Made while another Account was signed in: that Account's, wherever it is. */
	const ownedElsewhere = (record: { owner?: string }) =>
		record.owner !== undefined && record.owner !== input.account;
	// Only a text new to the account is held: one the account holds under its ID already went up.
	const importHeld = (doc: DeviceDocument) =>
		input.sendHeld !== true &&
		!known(doc.id) &&
		doc.holdUntil !== undefined &&
		doc.holdUntil > now;

	const writes: LocalWrite[] = [];

	// Deletes made here. One the server never knew about says nothing to it, and one made while
	// another Account was signed in waits here for that Account. One made signed out on a
	// device another Account used goes only once the reader adds it.
	const deletes = new Map<string, SyncTombstone>();
	/** Deletes the reader can still undo: they wait here, and their documents stay off. */
	const undoable = new Set<string>();
	let holdEnds: number | null = null;
	const holdTo = (until: number) => {
		holdEnds = holdEnds === null ? until : Math.min(holdEnds, until);
	};
	let unownedDeletes = 0;
	for (const stored of byId(device.tombstones)) {
		if (ownedElsewhere(stored)) continue;
		// One dated after now was made before the clock was put back: its deadline means nothing.
		if (
			input.sendHeld !== true &&
			stored.undoUntil !== undefined &&
			stored.undoUntil > now &&
			stored.deletedAt <= now
		) {
			undoable.add(stored.id);
			holdTo(stored.undoUntil);
			continue;
		}
		if (!known(stored.id)) continue;
		if (
			stored.owner === undefined &&
			otherAccount !== undefined &&
			input.firstSyncAnswer !== "add"
		) {
			unownedDeletes++;
			continue;
		}
		const { undoUntil: _undo, ...local } = withoutOwner(stored);
		const held = serverDead.get(local.id);
		if (held === undefined || !same(mergeTombstone(held, local), held)) {
			deletes.set(local.id, local);
		}
	}
	// Keep on this device only acts as a delete everywhere else, of that text only, and only
	// when the Account that owns the document chose it: another reader of this device, or
	// someone signed out, deletes nothing of an Account's.
	for (const doc of localDocs) {
		const held = serverLive.get(doc.id);
		if (
			doc.deviceOnly &&
			doc.owner !== undefined &&
			doc.owner === input.account &&
			doc.deviceOnlyBy === doc.owner &&
			held?.contentHash === doc.contentHash &&
			!deletes.has(doc.id)
		) {
			deletes.set(doc.id, {
				id: doc.id,
				contentHash: doc.contentHash,
				deletedAt: doc.deviceOnlyChangedAt,
			});
		}
	}
	const live = byId(server.documents).filter(
		(doc) => !deletes.has(doc.id) && !undoable.has(doc.id),
	);
	const twinOf = new Map<string, SyncDocument>();
	for (const doc of live) {
		if (!twinOf.has(doc.contentHash)) twinOf.set(doc.contentHash, doc);
	}

	/** Texts the account holds only until their delete here goes up. */
	const leavingTexts = new Set(
		server.documents
			.filter((doc) => undoable.has(doc.id))
			.map((doc) => doc.contentHash),
	);

	const localIds = new Set(localDocs.map((doc) => doc.id));
	const claimed = new Set<string>();
	const plans = new Map<string, Plan>();
	/** Re-key onto the account's copy of this text, unless another document here has its ID. */
	const matchByHash = (doc: DeviceDocument, again: boolean): Plan => {
		const twin = twinOf.get(doc.contentHash);
		if (twin === undefined)
			return leavingTexts.has(doc.contentHash)
				? { kind: "duplicate" }
				: { kind: "unmatched", again };
		if (claimed.has(twin.id) || localIds.has(twin.id))
			return { kind: "duplicate" };
		claimed.add(twin.id);
		return { kind: "rekey", to: twin };
	};
	for (const doc of localDocs) {
		if (doc.deviceOnly || ownedElsewhere(doc)) {
			plans.set(doc.id, { kind: "device-only" });
			continue;
		}
		if (importHeld(doc)) {
			plans.set(doc.id, { kind: "held" });
			continue;
		}
		const dead = serverDead.get(doc.id);
		if (dead !== undefined) {
			// A delete beats the document, unless "Keep on this device only" was turned off, or
			// the delete undone, later.
			if (
				Math.max(doc.deviceOnlyChangedAt, doc.revivedAt ?? 0) <= dead.deletedAt
			) {
				plans.set(doc.id, { kind: "removed" });
				continue;
			}
			plans.set(doc.id, matchByHash(doc, true));
			continue;
		}
		const held = deletes.has(doc.id) ? undefined : serverLive.get(doc.id);
		if (held !== undefined && held.contentHash === doc.contentHash) {
			claimed.add(held.id);
			plans.set(doc.id, { kind: "merge", with: held });
			continue;
		}
		// An ID the account holds with another text is that text's: this one moves off it.
		plans.set(doc.id, matchByHash(doc, held !== undefined));
	}

	// A text this device never had cannot be uploaded: only the account could bring it back.
	for (const doc of localDocs) {
		if (doc.awaitingText === true && plans.get(doc.id)?.kind === "unmatched")
			plans.set(doc.id, { kind: "text-gone" });
	}
	exposedHashes = new Set(
		localDocs
			.filter((doc) => {
				const kind = plans.get(doc.id)?.kind;
				return kind !== undefined && kind !== "device-only" && kind !== "held";
			})
			.map((doc) => doc.contentHash),
	);
	const unmatched = localDocs.filter(
		(doc) => plans.get(doc.id)?.kind === "unmatched",
	);
	// On a device another Account was signed in on, what was made signed out is nobody's
	// yet: every pass asks before any of it goes up, even to an empty account (issues 111,
	// 113).
	const askUnowned = otherAccount !== undefined;
	const sharedLater = (session: SyncSession) => {
		if (session.documentId === null) return true;
		const plan = plans.get(session.documentId)?.kind;
		return plan !== "device-only" && plan !== "held";
	};
	const serverHas = (records: readonly { id: string }[]) => {
		const ids = new Set(records.map((each) => each.id));
		return (record: { id: string }) => ids.has(record.id);
	};
	const onServer = {
		sessions: serverHas(server.sessions),
		goals: serverHas(server.dailyGoalChanges),
		results: serverHas(server.trainingResults),
	};
	const unownedNew = <
		T extends { id: string; owner?: string; localOnly?: true },
	>(
		records: readonly T[],
		held: (record: T) => boolean,
	) =>
		records.filter(
			(each) =>
				each.owner === undefined && each.localOnly !== true && !held(each),
		);
	const unownedSettings = Object.entries(device.settings).filter(
		([key, entry]) =>
			takes(key, entry) &&
			entry.owner === undefined &&
			entry.localOnly !== true &&
			!same(
				entry,
				Object.hasOwn(server.settings, key) ? server.settings[key] : undefined,
			),
	).length;
	const looseRecords = askUnowned
		? unownedDeletes +
			unownedSettings +
			unownedNew(device.sessions, onServer.sessions).filter(sharedLater)
				.length +
			unownedNew(device.dailyGoalChanges, onServer.goals).length +
			unownedNew(device.trainingResults, onServer.results).length
		: 0;
	const unownedDocs = unmatched.filter((doc) => doc.owner === undefined);
	// An import made signed out and still in its hold goes up once the hold ends, and that pass
	// is no First sync: it is asked about now.
	const heldDocs = localDocs.filter(
		(doc) => plans.get(doc.id)?.kind === "held",
	);
	const heldUnowned = askUnowned
		? heldDocs.filter((doc) => doc.owner === undefined)
		: [];
	const asksUnowned =
		askUnowned &&
		(unownedDocs.length > 0 || heldUnowned.length > 0 || looseRecords > 0);
	// An import still in its hold is asked about at First sync too: once the hold ends, the
	// pass that sends it is no First sync.
	const asks =
		(firstSync &&
			live.length > 0 &&
			(unmatched.length > 0 || heldDocs.length > 0)) ||
		asksUnowned;
	if (asks && input.firstSyncAnswer === undefined) {
		// After First sync, only what was made signed out is in question.
		const documents = firstSync
			? unmatched.length + heldDocs.length
			: unownedDocs.length + heldUnowned.length;
		return askUnowned
			? { status: "question", documents, records: looseRecords }
			: { status: "question", documents };
	}
	const keep = asks && input.firstSyncAnswer === "keep";
	// Unless the reader added them, what was made signed out stays here: loose records
	// become device-only, and a text the account also holds takes the account's copy.
	const keepUnowned = askUnowned && input.firstSyncAnswer !== "add";

	const pushed = new Map<string, SyncDocument>();
	const uploads: string[] = [];
	const rekeyed = new Map<string, string>();
	const deviceOnlyAfter = new Set<string>();
	const textsHere = new Set<string>();
	const uploadedTexts = new Set<string>();
	/** Documents whose text is gone: their Sessions are history, and still go up. */
	const goneHere = new Set<string>();
	/** Kept on this device only by the reader's answer, stamped with who answered. */
	const keepHere = (id: string) => {
		writes.push({
			kind: "set-device-only",
			id,
			at: now,
			...(input.account === undefined ? {} : { by: input.account }),
		});
		deviceOnlyAfter.add(id);
	};

	/** Merges one document here with the account's copy. False when it cannot go up. */
	const settle = (
		stored: SyncDocument,
		account: SyncDocument | undefined,
		mine: boolean,
	): boolean => {
		if (keepUnowned && !mine && account !== undefined) {
			if (!same(account, stored))
				writes.push({
					kind: "update-document",
					document: account,
					replace: true,
				});
			return true;
		}
		const local = believedHere(stored, now);
		const merged = account ? mergeDocument(local, account) : local;
		if (!same(merged, stored))
			writes.push({ kind: "update-document", document: merged });
		// One the account would refuse stays here, and the rest of the pass goes on without it.
		if (!isPushableDocument(merged)) return false;
		if (account === undefined || !same(merged, account))
			pushed.set(merged.id, merged);
		return true;
	};

	for (const doc of localDocs) {
		const plan = plans.get(doc.id) as Plan;
		const fields = syncFields(doc);
		const mine = doc.owner !== undefined;
		const gone = plan.kind === "text-gone";
		// Only Sync's own verdict on this pass changes the mark: a document kept here, held, or
		// another Account's keeps whatever it had.
		const settled = gone || plan.kind === "merge" || plan.kind === "rekey";
		if (
			doc.awaitingText === true &&
			settled &&
			(doc.textGone === true) !== gone
		)
			writes.push({ kind: "text-gone", id: doc.id, gone });
		switch (plan.kind) {
			case "device-only":
			case "held":
				textsHere.add(doc.contentHash);
				if (
					plan.kind === "held" &&
					((keepUnowned && !mine) || (keep && firstSync))
				) {
					keepHere(doc.id);
					break;
				}
				deviceOnlyAfter.add(doc.id);
				if (plan.kind === "held") holdTo(doc.holdUntil as number);
				break;
			case "removed":
				writes.push({ kind: "remove-document", id: doc.id });
				break;
			case "merge":
				textsHere.add(doc.contentHash);
				settle(fields, plan.with, mine);
				break;
			case "rekey":
				textsHere.add(doc.contentHash);
				writes.push({ kind: "rekey-document", from: doc.id, to: plan.to.id });
				rekeyed.set(doc.id, plan.to.id);
				settle({ ...fields, id: plan.to.id }, plan.to, mine);
				break;
			case "duplicate":
				textsHere.add(doc.contentHash);
				break;
			case "text-gone":
				// Nothing about it goes up, but the account's copy of the text, should another
				// device upload it, is downloaded onto this record rather than beside it.
				textsHere.add(doc.contentHash);
				goneHere.add(doc.id);
				break;
			case "unmatched":
				textsHere.add(doc.contentHash);
				// After First sync, Keep is about what was made signed out only.
				if (keep && (firstSync || doc.owner === undefined)) {
					keepHere(doc.id);
					break;
				}
				// A second copy here of a text uploaded just now stays as it is.
				if (uploadedTexts.has(doc.contentHash)) break;
				uploadedTexts.add(doc.contentHash);
				if (plan.again) {
					const fresh = input.newId();
					writes.push({ kind: "rekey-document", from: doc.id, to: fresh });
					rekeyed.set(doc.id, fresh);
					if (settle({ ...fields, id: fresh }, undefined, mine))
						uploads.push(fresh);
				} else if (settle(fields, undefined, mine)) {
					uploads.push(doc.id);
				}
				break;
		}
	}

	// Documents from the account, unless this device holds the same text (device-only, say).
	const local = new Set(
		localDocs.filter((doc) => !rekeyed.has(doc.id)).map((doc) => doc.id),
	);
	const downloads = live
		.filter(
			(doc) =>
				!local.has(doc.id) &&
				!claimed.has(doc.id) &&
				!textsHere.has(doc.contentHash),
		)
		.sort(
			(a, b) =>
				b.positionChangedAt - a.positionChangedAt || compareIds(a.id, b.id),
		);
	for (const doc of downloads)
		writes.push({ kind: "add-document", document: doc });

	// Sessions. One about a document the account doesn't hold, or holds only on this device,
	// stays here.
	const knownAfter = new Set([
		...live.map((doc) => doc.id),
		...pushed.keys(),
		...serverDead.keys(),
		...deletes.keys(),
		...[...undoable].filter(known),
		...goneHere,
	]);
	const shareable = (session: SyncSession) =>
		session.documentId === null ||
		(!deviceOnlyAfter.has(session.documentId) &&
			knownAfter.has(session.documentId));
	const serverSessions = new Map(
		server.sessions.map((each) => [each.id, each]),
	);
	const pushedSessions: SyncSession[] = [];
	for (const stored of byId(device.sessions)) {
		const mine = stored;
		const held = serverSessions.get(mine.id);
		const movedTo =
			mine.documentId === null ? undefined : rekeyed.get(mine.documentId);
		if (mine.localOnly || ownedElsewhere(mine)) {
			// Recorded while its document was device-only, or another Account's: it follows its
			// document here, only.
			if (movedTo !== undefined)
				writes.push({
					kind: "put-session",
					session: { ...mine, documentId: movedTo },
				});
			continue;
		}
		if (keepUnowned && mine.owner === undefined && held === undefined) {
			writes.push({
				kind: "put-session",
				session: {
					...mine,
					...(movedTo === undefined ? {} : { documentId: movedTo }),
					localOnly: true,
				},
			});
			continue;
		}
		const moved =
			held === undefined && movedTo !== undefined
				? { ...mine, documentId: movedTo }
				: mine;
		const merged = held ? mergeSession(moved, held) : moved;
		if (!same(merged, stored))
			writes.push({ kind: "put-session", session: merged });
		if ((held === undefined || !same(merged, held)) && shareable(merged)) {
			pushedSessions.push(merged);
		}
	}
	const localSessions = new Set(device.sessions.map((each) => each.id));
	for (const theirs of byId(server.sessions)) {
		if (!localSessions.has(theirs.id))
			writes.push({ kind: "put-session", session: theirs });
	}

	// Settings, one key at a time. Another Account's value stays out of the merge: it is never
	// sent, and the signed-in Account's own value is the one this device shows.
	const pushedSettings: Record<string, SettingEntry> = {};
	const settingsHere = Object.fromEntries(
		Object.entries(device.settings).filter(([key, entry]) => takes(key, entry)),
	);
	const mySettings = Object.fromEntries(
		Object.entries(settingsHere)
			.filter(
				([, entry]) =>
					!ownedElsewhere(entry) &&
					entry.localOnly !== true &&
					!(keepUnowned && entry.owner === undefined),
			)
			.map(([key, entry]) => [key, withoutOwner(entry)]),
	);
	// Changed signed out and kept: it stays here, for nobody, and is not asked about again.
	if (keepUnowned) {
		for (const [key, entry] of Object.entries(settingsHere)) {
			if (entry.owner === undefined && entry.localOnly !== true)
				writes.push({
					kind: "put-setting",
					key,
					entry: { ...entry, localOnly: true },
				});
		}
	}
	const theirSettings = Object.fromEntries(
		Object.entries(server.settings).filter(
			([key, entry]) => keysThatSync.has(key) && !hiddenPlace(key, entry),
		),
	);
	for (const [key, entry] of Object.entries(
		mergeSettings(mySettings, theirSettings),
	)) {
		const kept =
			input.account === undefined ? entry : { ...entry, owner: input.account };
		const here = Object.hasOwn(settingsHere, key)
			? settingsHere[key]
			: undefined;
		if (!same(kept, here))
			writes.push({ kind: "put-setting", key, entry: kept });
		if (!same(entry, theirSettings[key])) {
			Object.defineProperty(pushedSettings, key, {
				value: entry,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
	}

	// Insert-once records: the account's copy is the one kept. Another Account's, or one kept
	// on this device only, never goes up.
	const insertOnce = <
		T extends { id: string; owner?: string; localOnly?: true },
	>(
		stored: readonly T[],
		theirs: readonly T[],
		write: (record: T) => LocalWrite,
	): T[] => {
		const held = new Map(theirs.map((each) => [each.id, each]));
		const kept = new Map(stored.map((each) => [each.id, each]));
		const mine = stored.map(
			(record): T =>
				keepUnowned && record.owner === undefined && !held.has(record.id)
					? { ...record, localOnly: true }
					: record,
		);
		for (const record of mergeInsertOnce(theirs, mine)) {
			if (!same(record, kept.get(record.id))) writes.push(write(record));
		}
		return byId(
			mine.filter(
				(each) =>
					each.localOnly !== true &&
					!ownedElsewhere(each) &&
					!held.has(each.id),
			),
		);
	};
	const pushedGoals = insertOnce(
		device.dailyGoalChanges,
		server.dailyGoalChanges,
		(change) => ({
			kind: "put-goal-change",
			change,
		}),
	);
	const pushedResults = insertOnce(
		device.trainingResults,
		server.trainingResults,
		(result) => ({
			kind: "put-training-result",
			result,
		}),
	);

	// A delete waiting for another Account stays until that Account's pass can send it, and one
	// the reader can still undo until a pass after that.
	for (const local of byId(device.tombstones)) {
		if (!ownedElsewhere(local) && !undoable.has(local.id))
			writes.push({ kind: "drop-tombstone", id: local.id });
	}

	const push: Push = {
		documents: byId(pushed.values()),
		uploads: uploads.sort(compareIds),
		tombstones: byId(deletes.values()),
		sessions: pushedSessions.map(withoutOwner),
		settings: pushedSettings,
		dailyGoalChanges: pushedGoals.map(withoutOwner),
		trainingResults: pushedResults.map(withoutOwner),
	};
	const serverAfter = applyPush(server, push).server;
	// What the account now holds is that Account's: a later reader of this device cannot
	// take it into theirs.
	if (input.account !== undefined) {
		const after = applyWrites(device, writes, server.generation);
		const unowned = (
			here: readonly { id: string; owner?: string }[],
			there: readonly { id: string }[],
		) => {
			const held = new Set(there.map((each) => each.id));
			return here
				.filter((each) => each.owner === undefined && held.has(each.id))
				.map((each) => each.id)
				.sort(compareIds);
		};
		const own = {
			kind: "own" as const,
			account: input.account,
			documents: unowned(after.documents, serverAfter.documents),
			sessions: unowned(after.sessions, serverAfter.sessions),
			dailyGoalChanges: unowned(
				after.dailyGoalChanges,
				serverAfter.dailyGoalChanges,
			),
			trainingResults: unowned(
				after.trainingResults,
				serverAfter.trainingResults,
			),
		};
		if (
			own.documents.length +
				own.sessions.length +
				own.dailyGoalChanges.length +
				own.trainingResults.length >
			0
		)
			writes.push(own);
	}
	return {
		status: "synced",
		generation: server.generation,
		device: applyWrites(device, writes, server.generation),
		server: serverAfter,
		writes,
		push,
		downloads: downloads.map((doc) => doc.id),
		holdEnds,
	};
}

/** The record as the server keeps it: who owns it on a device is the device's business. */
function withoutOwner<T extends { owner?: string }>(record: T): T {
	const { owner: _owner, ...rest } = record;
	return rest as T;
}

/** The device's state once `writes` are applied in order. */
function applyWrites(
	state: DeviceState,
	writes: readonly LocalWrite[],
	generation: string,
): DeviceState {
	let documents = [...state.documents];
	let tombstones = [...state.tombstones];
	const sessions = new Map(state.sessions.map((each) => [each.id, each]));
	const settings = { ...state.settings };
	const goals = new Map(state.dailyGoalChanges.map((each) => [each.id, each]));
	const results = new Map(state.trainingResults.map((each) => [each.id, each]));
	const edit = (
		id: string,
		change: (doc: DeviceDocument) => DeviceDocument,
	) => {
		documents = documents.map((doc) => (doc.id === id ? change(doc) : doc));
	};
	for (const write of writes) {
		switch (write.kind) {
			case "add-document":
				documents.push({
					...write.document,
					deviceOnly: false,
					deviceOnlyChangedAt: 0,
				});
				break;
			case "update-document":
				edit(write.document.id, (doc) => ({ ...doc, ...write.document }));
				break;
			case "rekey-document":
				edit(write.from, ({ revivedAt: _revived, ...doc }) => ({
					...doc,
					id: write.to,
				}));
				break;
			case "remove-document":
				documents = documents.filter((doc) => doc.id !== write.id);
				break;
			case "set-device-only":
				edit(write.id, ({ deviceOnlyBy: _by, ...doc }) => ({
					...doc,
					deviceOnly: true,
					deviceOnlyChangedAt: write.at,
					...(write.by === undefined ? {} : { deviceOnlyBy: write.by }),
				}));
				break;
			case "text-gone":
				edit(write.id, ({ textGone: _gone, ...doc }) =>
					write.gone ? { ...doc, textGone: true } : doc,
				);
				break;
			case "drop-tombstone":
				tombstones = tombstones.filter((each) => each.id !== write.id);
				break;
			case "put-session":
				sessions.set(write.session.id, write.session);
				break;
			case "put-setting":
				Object.defineProperty(settings, write.key, {
					value: write.entry,
					enumerable: true,
					writable: true,
					configurable: true,
				});
				break;
			case "put-goal-change":
				goals.set(write.change.id, write.change);
				break;
			case "put-training-result":
				results.set(write.result.id, write.result);
				break;
			case "own": {
				const stamp = <T extends { id: string }>(
					records: Map<string, T>,
					ids: readonly string[],
				) => {
					for (const id of ids) {
						const record = records.get(id);
						if (record !== undefined)
							records.set(id, { ...record, owner: write.account });
					}
				};
				const docIds = new Set(write.documents);
				documents = documents.map((doc) =>
					docIds.has(doc.id) ? { ...doc, owner: write.account } : doc,
				);
				stamp(sessions, write.sessions);
				stamp(goals, write.dailyGoalChanges);
				stamp(results, write.trainingResults);
				break;
			}
		}
	}
	return {
		generation,
		documents,
		tombstones,
		settings,
		sessions: [...sessions.values()],
		dailyGoalChanges: [...goals.values()],
		trainingResults: [...results.values()],
	};
}

/**
 * The server's side of a sync: merge one device's push into the Account. A tombstone beats
 * the live document, and a new document whose text the Account already holds under another
 * ID is refused, so the Account keeps one copy of each text; so is a document whose ID the
 * Account holds with another text. A push holding a record the merge cannot interpret
 * throws a `SyncError` (`invalid-argument`) and changes nothing.
 */
export function applyPush(
	server: ServerState,
	push: Push,
): { server: ServerState; refused: Refusal[] } {
	checkPush(push);
	const tombstones = mergeTombstones(server.tombstones, push.tombstones);
	const dead = new Set(tombstones.map((each) => each.id));
	const live = new Map(
		server.documents
			.filter((doc) => !dead.has(doc.id))
			.map((doc) => [doc.id, doc]),
	);
	const refused: Refusal[] = [];
	for (const doc of byId(push.documents)) {
		if (dead.has(doc.id)) continue;
		const held = live.get(doc.id);
		if (held !== undefined) {
			if (held.contentHash !== doc.contentHash) {
				refused.push({ id: doc.id, existingId: held.id });
				continue;
			}
			live.set(doc.id, mergeDocument(held, syncFields(doc)));
			continue;
		}
		const twin = [...live.values()].find(
			(each) => each.contentHash === doc.contentHash,
		);
		if (twin !== undefined) {
			refused.push({ id: doc.id, existingId: twin.id });
			continue;
		}
		live.set(doc.id, syncFields(doc));
	}
	return {
		server: {
			generation: server.generation,
			documents: byId(live.values()),
			tombstones,
			sessions: mergeSessions(
				server.sessions,
				push.sessions.filter((each) => each.localOnly !== true),
			),
			settings: mergeSettings(server.settings, push.settings),
			dailyGoalChanges: mergeInsertOnce(
				server.dailyGoalChanges,
				push.dailyGoalChanges,
			),
			trainingResults: mergeInsertOnce(
				server.trainingResults,
				push.trainingResults,
			),
		},
		refused,
	};
}
