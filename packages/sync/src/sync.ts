import {
	canonicalJson,
	mergeDocument,
	mergeInsertOnce,
	mergeSession,
	mergeSessions,
	mergeSettings,
	mergeTombstone,
	mergeTombstones,
} from "./merge.ts";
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
import { checkPush } from "./validate.ts";

/** The settings that sync. Every other key stays on the device. */
export const SYNCED_SETTINGS: readonly string[] = ["libraryLineHidden"];

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const byId = <T extends { id: string }>(records: Iterable<T>): T[] =>
	[...records].sort((a, b) => compareIds(a.id, b.id));

/** Only the fields that sync. Whatever else the device keeps, such as the source URL, stays. */
function syncFields(doc: SyncDocument): SyncDocument {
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
	/** The account holds its text under an ID another document here has: left as it is. */
	| { kind: "duplicate" };

/**
 * One sync of one device with the server: the device's records and the server's in, the
 * writes for the device and the push for the server out. The device applies `writes` once
 * the server accepts `push`; `device` and `server` are the states both then hold.
 */
export function syncDevice(input: SyncInput): SyncResult {
	const { device, server, now } = input;
	const syncedKeys = new Set(input.syncedSettings ?? SYNCED_SETTINGS);
	const firstSync = device.generation !== server.generation;
	const serverLive = new Map(server.documents.map((doc) => [doc.id, doc]));
	const serverDead = new Map(server.tombstones.map((each) => [each.id, each]));
	const known = (id: string) => serverLive.has(id) || serverDead.has(id);
	const { otherAccount } = input;
	/** Held here for the Account signed in: its own again from this pass on. */
	const ownAgain = (keptFor: string | undefined) =>
		keptFor !== undefined && keptFor === input.account;
	/** Held here for an Account that is not the one signed in. */
	const heldElsewhere = (keptFor: string | undefined) =>
		keptFor !== undefined && keptFor !== input.account;
	const importHeld = (doc: DeviceDocument) =>
		input.sendHeld !== true &&
		doc.holdUntil !== undefined &&
		doc.holdUntil > now;

	const writes: LocalWrite[] = [];
	// Documents a Keep held here for this Account: released before anything else is decided.
	const released = new Set<string>();
	const localDocs = byId(device.documents).map((doc): DeviceDocument => {
		if (!ownAgain(doc.keptFor)) return doc;
		released.add(doc.id);
		writes.push({ kind: "release-document", id: doc.id });
		const { keptFor: _held, ...rest } = doc;
		return { ...rest, deviceOnly: false };
	});

	// Deletes made here. One the server never knew about says nothing to it.
	const deletes = new Map<string, SyncTombstone>();
	for (const local of byId(device.tombstones)) {
		if (!known(local.id)) continue;
		const held = serverDead.get(local.id);
		if (held === undefined || !same(mergeTombstone(held, local), held)) {
			deletes.set(local.id, local);
		}
	}
	// Keep on this device only acts as a delete everywhere else, of that text only. A document
	// held here for another Account is not the reader's choice and never deletes anything.
	for (const doc of localDocs) {
		const held = serverLive.get(doc.id);
		if (
			doc.deviceOnly &&
			doc.keptFor === undefined &&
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
	const live = byId(server.documents).filter((doc) => !deletes.has(doc.id));
	const twinOf = new Map<string, SyncDocument>();
	for (const doc of live) {
		if (!twinOf.has(doc.contentHash)) twinOf.set(doc.contentHash, doc);
	}

	const localIds = new Set(localDocs.map((doc) => doc.id));
	const claimed = new Set<string>();
	const plans = new Map<string, Plan>();
	/** Re-key onto the account's copy of this text, unless another document here has its ID. */
	const matchByHash = (doc: DeviceDocument, again: boolean): Plan => {
		const twin = twinOf.get(doc.contentHash);
		if (twin === undefined) return { kind: "unmatched", again };
		if (claimed.has(twin.id) || localIds.has(twin.id))
			return { kind: "duplicate" };
		claimed.add(twin.id);
		return { kind: "rekey", to: twin };
	};
	for (const doc of localDocs) {
		if (doc.deviceOnly || heldElsewhere(doc.keptFor)) {
			plans.set(doc.id, { kind: "device-only" });
			continue;
		}
		if (importHeld(doc)) {
			plans.set(doc.id, { kind: "held" });
			continue;
		}
		const dead = serverDead.get(doc.id);
		if (dead !== undefined) {
			// A delete beats the document, unless "Keep on this device only" was turned off later.
			if (doc.deviceOnlyChangedAt <= dead.deletedAt) {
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

	const unmatched = localDocs.filter(
		(doc) => plans.get(doc.id)?.kind === "unmatched",
	);
	const asks =
		firstSync &&
		(live.length > 0 || otherAccount !== undefined) &&
		unmatched.length > 0;
	if (asks && input.firstSyncAnswer === undefined) {
		return { status: "question", documents: unmatched.length };
	}
	const keep = asks && input.firstSyncAnswer === "keep";
	// First sync on a device another Account last synced: unless the reader answered "add",
	// nothing here the account lacks goes up, whether or not a question was asked. It is held
	// for that other Account, and a text both hold takes the account's copy as it is.
	const keepHere =
		firstSync && otherAccount !== undefined && input.firstSyncAnswer !== "add";

	const pushed = new Map<string, SyncDocument>();
	const uploads: string[] = [];
	const rekeyed = new Map<string, string>();
	const deviceOnlyAfter = new Set<string>();
	const textsHere = new Set<string>();
	const uploadedTexts = new Set<string>();
	let holdEnds: number | null = null;

	const settle = (
		local: SyncDocument,
		account: SyncDocument | undefined,
		mine: boolean,
	) => {
		if (keepHere && !mine && account !== undefined) {
			if (!same(account, local))
				writes.push({ kind: "update-document", document: account });
			return;
		}
		const merged = account ? mergeDocument(local, account) : local;
		if (!same(merged, local))
			writes.push({ kind: "update-document", document: merged });
		if (account === undefined || !same(merged, account))
			pushed.set(merged.id, merged);
	};

	for (const doc of localDocs) {
		const plan = plans.get(doc.id) as Plan;
		const fields = syncFields(doc);
		const mine = released.has(doc.id);
		switch (plan.kind) {
			case "device-only":
			case "held":
				deviceOnlyAfter.add(doc.id);
				textsHere.add(doc.contentHash);
				if (plan.kind === "held") {
					const until = doc.holdUntil as number;
					holdEnds = holdEnds === null ? until : Math.min(holdEnds, until);
				}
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
			case "unmatched":
				textsHere.add(doc.contentHash);
				if (keep) {
					// Another Account's document is held for it; the reader's own is device-only.
					writes.push(
						otherAccount !== undefined && !mine
							? { kind: "hold-document", id: doc.id, account: otherAccount }
							: { kind: "set-device-only", id: doc.id, at: now },
					);
					deviceOnlyAfter.add(doc.id);
					break;
				}
				// A second copy here of a text uploaded just now stays as it is.
				if (uploadedTexts.has(doc.contentHash)) break;
				uploadedTexts.add(doc.contentHash);
				if (plan.again) {
					const fresh = input.newId();
					writes.push({ kind: "rekey-document", from: doc.id, to: fresh });
					rekeyed.set(doc.id, fresh);
					settle({ ...fields, id: fresh }, undefined, mine);
					uploads.push(fresh);
				} else {
					settle(fields, undefined, mine);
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
		const mine = ownAgain(stored.keptFor) ? withoutMark(stored) : stored;
		const held = serverSessions.get(mine.id);
		const movedTo =
			mine.documentId === null ? undefined : rekeyed.get(mine.documentId);
		if (mine.localOnly || heldElsewhere(mine.keptFor)) {
			// Recorded while its document was device-only, or held for another Account: it
			// follows its document here, only.
			if (movedTo !== undefined)
				writes.push({
					kind: "put-session",
					session: { ...mine, documentId: movedTo },
				});
			continue;
		}
		if (keepHere && mine === stored && held === undefined) {
			writes.push({
				kind: "put-session",
				session: {
					...mine,
					...(movedTo === undefined ? {} : { documentId: movedTo }),
					keptFor: otherAccount as string,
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

	// Settings, one key at a time.
	const pushedSettings: Record<string, SettingEntry> = {};
	const syncedOnly = (all: Record<string, SettingEntry>) =>
		Object.fromEntries(
			Object.entries(all).filter(([key]) => syncedKeys.has(key)),
		);
	const mySettings = syncedOnly(device.settings);
	const theirSettings = syncedOnly(server.settings);
	for (const [key, entry] of Object.entries(
		mergeSettings(mySettings, theirSettings),
	)) {
		if (!same(entry, mySettings[key]))
			writes.push({ kind: "put-setting", key, entry });
		if (!same(entry, theirSettings[key])) {
			Object.defineProperty(pushedSettings, key, {
				value: entry,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
	}

	// Insert-once records: the account's copy is the one kept. One held here for another
	// Account never goes up.
	const insertOnce = <T extends { id: string; keptFor?: string }>(
		stored: readonly T[],
		theirs: readonly T[],
		write: (record: T) => LocalWrite,
	): T[] => {
		const held = new Map(theirs.map((each) => [each.id, each]));
		const kept = new Map(stored.map((each) => [each.id, each]));
		const mine = stored.map((record): T => {
			if (ownAgain(record.keptFor)) return withoutMark(record);
			if (record.keptFor === undefined && keepHere && !held.has(record.id))
				return { ...record, keptFor: otherAccount as string };
			return record;
		});
		for (const record of mergeInsertOnce(theirs, mine)) {
			if (!same(record, kept.get(record.id))) writes.push(write(record));
		}
		return byId(
			mine.filter((each) => each.keptFor === undefined && !held.has(each.id)),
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

	for (const local of byId(device.tombstones)) {
		writes.push({ kind: "drop-tombstone", id: local.id });
	}

	const push: Push = {
		documents: byId(pushed.values()),
		uploads: uploads.sort(compareIds),
		tombstones: byId(deletes.values()),
		sessions: pushedSessions,
		settings: pushedSettings,
		dailyGoalChanges: pushedGoals,
		trainingResults: pushedResults,
	};
	return {
		status: "synced",
		generation: server.generation,
		device: applyWrites(device, writes, server.generation),
		server: applyPush(server, push).server,
		writes,
		push,
		downloads: downloads.map((doc) => doc.id),
		holdEnds,
	};
}

/** The record without the mark that held it here for an Account. */
function withoutMark<T extends { keptFor?: string }>(record: T): T {
	const { keptFor: _held, ...rest } = record;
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
				edit(write.from, (doc) => ({ ...doc, id: write.to }));
				break;
			case "remove-document":
				documents = documents.filter((doc) => doc.id !== write.id);
				break;
			case "set-device-only":
				edit(write.id, (doc) => ({
					...doc,
					deviceOnly: true,
					deviceOnlyChangedAt: write.at,
				}));
				break;
			case "hold-document":
				edit(write.id, (doc) => ({
					...doc,
					deviceOnly: true,
					keptFor: write.account,
				}));
				break;
			case "release-document":
				edit(write.id, (doc) => ({ ...withoutMark(doc), deviceOnly: false }));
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
				push.sessions.filter(
					(each) => each.localOnly !== true && each.keptFor === undefined,
				),
			),
			settings: mergeSettings(server.settings, push.settings),
			dailyGoalChanges: mergeInsertOnce(
				server.dailyGoalChanges,
				push.dailyGoalChanges.filter((each) => each.keptFor === undefined),
			),
			trainingResults: mergeInsertOnce(
				server.trainingResults,
				push.trainingResults.filter((each) => each.keptFor === undefined),
			),
		},
		refused,
	};
}
