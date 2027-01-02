import type { Position } from "@speeedy/contracts";
import {
	applyPush,
	type DeviceDocument,
	type DeviceState,
	type FirstSyncAnswer,
	type LocalWrite,
	type Push,
	type ServerState,
	SYNCED_SETTINGS,
	type SyncDocument,
	type SyncTombstone,
	syncDevice,
	syncFields,
} from "@speeedy/sync";
import { emptyPush, halvePush, isEmptyPush, splitPush } from "./split-push.ts";
import {
	announceDocument,
	downloadText,
	isSyncFailure,
	type PlusEnded,
	pullAll,
	pushSync,
	type SyncFailure,
	uploadText,
} from "./transport.ts";

// One pass of Sync: read what this device holds, ask the account, let the shared merge rules
// (packages/sync) decide, then upload texts, push, apply and download. Nothing here keeps
// state of its own: the Library and the device's cursor are the state, so a pass can be
// re-run from scratch after any failure.

/**
 * What the engine needs from the device. The Library implements it in `library/port.ts`;
 * tests implement it over arrays, which is why no IndexedDB appears in this file.
 */
export type SyncPort = {
	/**
	 * Everything this device holds that Sync looks at, as of `generation`: the server
	 * generation this device last synced with, or null before its first sync.
	 */
	readDevice(generation: string | null): Promise<DeviceState>;
	/** One document as this device holds it now, or null when it is gone. */
	document(id: string): Promise<DeviceDocument | null>;
	/** Applies the merge's writes, in order. */
	applyWrites(writes: readonly LocalWrite[]): Promise<void>;
	/** A document's text on this device, or null when it holds none. */
	textOf(id: string): Promise<string | null>;
	/**
	 * `account`'s documents from the account whose text has not arrived yet and can still be
	 * downloaded, newest Position first.
	 */
	awaitingText(account: string): Promise<SyncDocument[]>;
	/**
	 * Stores a document downloaded from the account, with its text. `owner`: the Account it
	 * was downloaded for, which owns it on this device. `newer-format`: the text is in a format
	 * this app cannot read, and the document says so until an update.
	 */
	receive(
		document: SyncDocument,
		text: string,
		owner?: string,
	): Promise<"stored" | "newer-format" | "refused">;
	/** A fresh document ID, for a document that has to be uploaded again. */
	newId(): string;
	now(): number;
};

/** Where a document was read to, and how far through it that is. */
export type Place = { position: Position; progress: number };

/** Why a new document stays on this device only. */
export type KeptHere = { id: string; reason: "full" | "too-big" };

/** A document whose Position this pass moved: read further (or back) on another device. */
export type PositionMove = {
	id: string;
	from: Place;
	to: Place;
	/** When the other device saved `to`, in ms since the epoch. */
	at: number;
};

export type SyncOutcome =
	| {
			status: "question";
			documents: number;
			/** Only when another Account used this device: reading records made signed out. */
			records?: number;
	  }
	| {
			status: "synced";
			cursor: string;
			writes: number;
			uploaded: number;
			/** Records the server would not take this pass; the next pass tries them again. */
			refused: number;
			/** The bytes of text the account holds, as of this pass. */
			usedBytes: number;
			/**
			 * New documents that stay on this device only: the account was full, or the
			 * document too big to sync (ticket 55).
			 */
			keptHere: KeptHere[];
			/** Positions another device moved, so an open document can say so. */
			moved: PositionMove[];
			/**
			 * How long until the earliest new import this pass left held may go up; null when
			 * none was held.
			 */
			holdLeftMs: number | null;
			/**
			 * Everything the account holds once this pass is done: the sign-out's removal takes
			 * only what is in it, without reading the account again (ticket 56).
			 */
			server: ServerState;
	  }
	| {
			status: "unavailable";
			/**
			 * `account-changed`: the session is now another Account's (a sign-in in another
			 * tab, say). Nothing moved; Sync starts again for whoever is signed in. `update`:
			 * the server no longer takes this app's protocol. Every change stays held here.
			 */
			reason:
				| "offline"
				| "signed-out"
				| "not-plus"
				| "sync-off"
				| "error"
				| "account-changed"
				| "update";
			detail?: string;
			/** With `not-plus`, when Plus ran and ended (ticket 56). */
			plusEnded?: PlusEnded;
	  };

export type SyncPass = {
	port: SyncPort;
	fetcher?: typeof fetch;
	/**
	 * The `generation.counter` the last successful push returned, or null before the first.
	 * Only its generation is used: it tells the merge whether this is a First sync.
	 */
	cursor: string | null;
	/** The reader's answer to First sync's one question, when they gave one. */
	firstSyncAnswer?: FirstSyncAnswer;
	/** The Account signed in. The pass stops if the server answers for another. */
	account?: string;
	/**
	 * Another Account that was signed in on this device before: First sync asks about what was
	 * made signed out even of an empty account, and keeps it here unless the reader adds it.
	 */
	otherAccount?: string;
	/** The page is going away: new imports go up now, though their hold has not ended. */
	sendHeld?: boolean;
	syncedSettings?: readonly string[];
};

/** Passes in a row that may end on documents the account will not take. */
const MAX_KEPT_HERE_ROUNDS = 4;

export async function runSync(pass: SyncPass): Promise<SyncOutcome> {
	const keptHere: KeptHere[] = [];
	// Each refusal ends a pass early and marks those documents, so the next pass leaves them
	// out. A document the Library would not mark comes back: then the pass gives up.
	for (let round = 0; ; round++) {
		const outcome = await runPass(pass);
		if (outcome.status === "kept-here" && round >= MAX_KEPT_HERE_ROUNDS)
			return { status: "unavailable", reason: "error", detail: "kept here" };
		if (outcome.status !== "kept-here")
			return outcome.status === "synced" && keptHere.length > 0
				? { ...outcome, keptHere: [...keptHere, ...outcome.keptHere] }
				: outcome;
		// The account would not take them: they are kept on this device only, and the pass
		// runs again without them, so nothing about them goes up (ticket 49).
		keptHere.push(...outcome.keptHere);
		const now = pass.port.now();
		await pass.port.applyWrites(
			outcome.keptHere.map(({ id }) => ({
				kind: "set-device-only" as const,
				id,
				at: now,
				...(pass.account === undefined ? {} : { by: pass.account }),
			})),
		);
	}
}

/** A refusal that keeps the document on this device only, or null for any other failure. */
function keptHereReason(failure: SyncFailure): KeptHere["reason"] | null {
	if (failure.kind !== "error" || failure.status !== 413) return null;
	if (failure.error === "library_full") return "full";
	if (failure.error === "document_too_large") return "too-big";
	return null;
}

/**
 * The server read the call and will never take it as it is: what it carried is at fault, not
 * the moment. Busy, down, signed out and paused are none of these.
 */
const isRefused = (failure: SyncFailure): boolean =>
	failure.kind === "error" &&
	[400, 404, 409, 413, 415, 422].includes(failure.status);

async function runPass({
	port,
	fetcher = fetch,
	cursor,
	firstSyncAnswer,
	account,
	otherAccount,
	sendHeld,
	syncedSettings = SYNCED_SETTINGS,
}: SyncPass): Promise<
	SyncOutcome | { status: "kept-here"; keptHere: KeptHere[] }
> {
	// The merge reads the server's side as the whole account: a document or delete missing
	// from it counts as unknown there. So every pass pulls everything (records only, never
	// texts), and the cursor serves only to say which generation this device last saw.
	const server = await pullAll(fetcher, null);
	if (isSyncFailure(server)) return unavailable(server);
	// The server says whose the session is. A tab still on an Account that signed out
	// elsewhere must not merge its Library into the one signed in now.
	if (account !== undefined && server.account !== account)
		return { status: "unavailable", reason: "account-changed" };
	// Every later call names that Account, and the server refuses it once the session is
	// another's, so a sign-in elsewhere mid-pass moves nothing.
	const pinned = server.account;

	const device = await port.readDevice(generationOf(cursor));
	const now = port.now();
	const merged = syncDevice({
		device,
		server,
		now,
		newId: () => port.newId(),
		firstSyncAnswer,
		...(account === undefined ? {} : { account }),
		...(otherAccount === undefined ? {} : { otherAccount }),
		...(sendHeld ? { sendHeld } : {}),
		syncedSettings,
	});
	if (merged.status === "question")
		return merged.records === undefined
			? { status: "question", documents: merged.documents }
			: {
					status: "question",
					documents: merged.documents,
					records: merged.records,
				};

	// The pass read the Library once, and what follows takes a while: everything that goes up
	// is checked against the Library again right before it does (security review of 55, M2).
	const deviceDocs = new Map(
		merged.device.documents.map((each) => [each.id, each]),
	);
	/** Where each document given a fresh ID by this merge still is, until the writes land. */
	const stillAt = new Map(
		merged.writes.flatMap((write) =>
			write.kind === "rekey-document" ? [[write.to, write.from]] : [],
		),
	);
	const here = (id: string) => stillAt.get(id) ?? id;
	const syncs = (
		record: Pick<DeviceDocument, "owner" | "deviceOnly"> | undefined | null,
	) =>
		!!record &&
		!record.deviceOnly &&
		(record.owner === undefined || record.owner === account);
	/** Uploaded just before the reader kept them here: their delete follows at once. */
	const takenBack: SyncTombstone[] = [];
	/** Documents whose text has not gone up: the push leaves them, and what is about them, out. */
	const missing = new Set(merged.push.uploads);

	const stillGoing = async (part: Push): Promise<Push> => {
		const current = await port.readDevice(device.generation);
		const documents = new Map(current.documents.map((each) => [each.id, each]));
		const sessions = new Map(current.sessions.map((each) => [each.id, each]));
		const deletes = new Set(current.tombstones.map((each) => each.id));
		const back = new Set(takenBack.map((each) => each.id));
		const goes = (id: string) =>
			!missing.has(id) && syncs(documents.get(here(id)));
		const mine = (
			record: { owner?: string; localOnly?: true } | undefined,
		): boolean =>
			record?.localOnly !== true &&
			(record?.owner === undefined || record.owner === account);
		return {
			...part,
			documents: part.documents.filter((each) => goes(each.id)),
			uploads: part.uploads.filter(goes),
			// A delete still stands unless the reader undid it, or lets the document sync again.
			tombstones: part.tombstones.filter(
				({ id }) =>
					back.has(id) || deletes.has(id) || documents.get(id)?.deviceOnly,
			),
			sessions: part.sessions.filter(({ id, documentId }) => {
				if (!mine(sessions.get(id))) return false;
				if (documentId === null) return true;
				const about = documents.get(here(documentId));
				// One about a document deleted here is history, and goes.
				return !missing.has(documentId) && (!about || syncs(about));
			}),
		};
	};

	// What the account holds, as far as this pass has got.
	let inAccount: ServerState = server;
	let cursorNow = "";
	let refused = 0;
	/** Deletes the server would not take: they wait here. */
	const keptDeletes = new Set<string>();
	const send = async (
		push: Push,
		parts = splitPush(push),
	): Promise<SyncFailure | null> => {
		for (const each of parts) {
			const part = isEmptyPush(each) ? each : await stillGoing(each);
			// One push is always made, for its cursor; an empty one after it says nothing.
			if (cursorNow !== "" && isEmptyPush(part)) continue;
			const pushed = await pushSync(fetcher, part, pinned);
			if (isSyncFailure(pushed)) {
				// The server refuses a push whole for one record it cannot take. That record is
				// left out, and the rest goes (security review of ticket 55, M3).
				if (!isRefused(pushed) || isEmptyPush(part)) return pushed;
				const halves = halvePush(part);
				if (halves === null) {
					refused++;
					for (const { id } of part.tombstones) keptDeletes.add(id);
					continue;
				}
				const failure = await send(part, halves);
				if (failure) return failure;
				continue;
			}
			cursorNow = pushed.cursor;
			refused += pushed.refused.length;
			// A setting key the account left out at its cap is not in it: sign-out counts it as
			// unsynced, and the next pass sends it again (security reviews of tickets 98, L2 and 124).
			const leftOut = new Set(pushed.leftOut);
			const taken = {
				...part,
				settings: Object.fromEntries(
					Object.entries(part.settings).filter(([key]) => !leftOut.has(key)),
				),
			};
			inAccount = applyPush(inAccount, taken).server;
		}
		return null;
	};

	// Deletes go first, so nothing that stops the pass later keeps a document the reader
	// deleted in the account (security review of ticket 55, M3).
	const { tombstones, ...records } = merged.push;
	if (tombstones.length > 0) {
		const failure = await send({ ...emptyPush(), tombstones });
		if (failure) return unavailable(failure);
	}

	// Texts go up before the records that name them: the server refuses a document whose text
	// it does not hold yet, and accepts the push only once the hashes line up.
	let uploaded = 0;
	let usedBytes = server.usedBytes;
	const keptHere: KeptHere[] = [];
	for (const id of merged.push.uploads) {
		const document = deviceDocs.get(id);
		if (!document || !syncs(await port.document(here(id)))) continue;
		const text = await port.textOf(here(id));
		if (text === null) continue;
		const bytes = new TextEncoder().encode(text).length;
		// Only what the account keeps: who owns it here, and who chose what, stay here.
		const announced = await announceDocument(
			fetcher,
			syncFields(document),
			bytes,
			pinned,
		);
		if (isSyncFailure(announced)) {
			const reason = keptHereReason(announced);
			if (reason !== null) keptHere.push({ id: here(id), reason });
			else if (isRefused(announced)) refused++;
			else return unavailable(announced);
			continue;
		}
		if (announced.status !== "upload") continue;
		if (!syncs(await port.document(here(id)))) continue;
		const put = await uploadText(fetcher, id, text, pinned);
		if (put !== true) {
			const reason = keptHereReason(put);
			if (reason !== null) keptHere.push({ id: here(id), reason });
			else if (isRefused(put)) refused++;
			else return unavailable(put);
			continue;
		}
		uploaded++;
		usedBytes += bytes;
		missing.delete(id);
		inAccount = {
			...inAccount,
			documents: [...inAccount.documents, syncFields(document)],
		};
		// Gone from here, its own delete says so; still here, only this can.
		const now = await port.document(here(id));
		if (now !== null && !syncs(now))
			takenBack.push({
				id,
				contentHash: document.contentHash,
				deletedAt: now.deviceOnly ? now.deviceOnlyChangedAt : port.now(),
			});
	}
	// What went up and may not stay is deleted before anything else is sent or given up on.
	if (takenBack.length > 0) {
		const failure = await send({ ...emptyPush(), tombstones: takenBack });
		if (failure) return unavailable(failure);
	}
	// Run again without them: the push would name documents whose text the account refused.
	if (keptHere.length > 0) return { status: "kept-here", keptHere };

	const failure = await send({ ...records, tombstones: [] });
	if (failure) return unavailable(failure);

	// Every record the push held was refused: one with none still gives the cursor.
	if (cursorNow === "") {
		const last = await send(emptyPush());
		if (last) return unavailable(last);
	}

	await port.applyWrites(
		merged.writes
			.filter(
				(write) =>
					write.kind !== "drop-tombstone" || !keptDeletes.has(write.id),
			)
			.map((write) =>
				write.kind === "own" ? onlyHeld(write, inAccount) : write,
			),
	);
	const moved = positionMoves(device, merged.writes);

	// Texts are not downloaded here: the documents are listed now, and `downloadTexts` brings
	// their texts afterwards, in the background (ticket 55).
	return {
		status: "synced",
		cursor: cursorNow,
		writes: merged.writes.length,
		uploaded,
		refused,
		usedBytes,
		keptHere,
		moved,
		holdLeftMs:
			merged.holdEnds === null ? null : Math.max(0, merged.holdEnds - now),
		server: {
			generation: inAccount.generation,
			documents: inAccount.documents,
			tombstones: inAccount.tombstones,
			sessions: inAccount.sessions,
			settings: inAccount.settings,
			dailyGoalChanges: inAccount.dailyGoalChanges,
			trainingResults: inAccount.trainingResults,
		},
	};
}

/** Only what reached the account becomes the Account's own: some may have stayed here. */
function onlyHeld(
	write: Extract<LocalWrite, { kind: "own" }>,
	server: ServerState,
): LocalWrite {
	const among = (records: readonly { id: string }[]) => {
		const ids = new Set(records.map((each) => each.id));
		return (id: string) => ids.has(id);
	};
	return {
		...write,
		documents: write.documents.filter(among(server.documents)),
		sessions: write.sessions.filter(among(server.sessions)),
		dailyGoalChanges: write.dailyGoalChanges.filter(
			among(server.dailyGoalChanges),
		),
		trainingResults: write.trainingResults.filter(
			among(server.trainingResults),
		),
	};
}

export type DownloadProgress = { done: number; total: number };

export type DownloadPass = {
	port: SyncPort;
	fetcher?: typeof fetch;
	/** The Account the texts are downloaded for. */
	account: string;
	/** Only this document: the reader is opening it. */
	only?: string;
	onProgress?: (progress: DownloadProgress) => void;
	/** Stops the run, with whatever text is in flight left unstored. */
	signal?: AbortSignal;
};

/**
 * Downloads the texts of documents the account listed on this device, newest Position first
 * (ticket 55). A text the account no longer serves is passed over, and the device going
 * offline, signed out or off Sync stops the run (`stopped`): the next one starts from there.
 */
export async function downloadTexts({
	port,
	fetcher = fetch,
	account,
	only,
	onProgress,
	signal,
}: DownloadPass): Promise<{
	downloaded: number;
	left: number;
	stopped: boolean;
}> {
	const waiting = (await port.awaitingText(account)).filter(
		(document) => only === undefined || document.id === only,
	);
	const total = waiting.length;
	let done = 0;
	onProgress?.({ done, total });
	for (const document of waiting) {
		const text = signal?.aborted
			? null
			: await downloadText(fetcher, document.id, account, signal);
		if (text === null || signal?.aborted)
			return { downloaded: done, left: total - done, stopped: true };
		if (isSyncFailure(text)) {
			// Only "not found" means this text is gone; anything else (busy, down, signed out)
			// stops the run, and the next one starts from here (security review of 55, L4).
			if (text.kind === "error" && text.status === 404) continue;
			return { downloaded: done, left: total - done, stopped: true };
		}
		if ((await port.receive(document, text, account)) !== "stored") continue;
		done++;
		onProgress?.({ done, total });
	}
	return { downloaded: done, left: total - done, stopped: false };
}

/** The documents whose Position the writes change, from where this device had them. */
export function positionMoves(
	device: DeviceState,
	writes: readonly LocalWrite[],
): PositionMove[] {
	const held = new Map(device.documents.map((doc) => [doc.id, doc]));
	const moves: PositionMove[] = [];
	for (const write of writes) {
		if (write.kind === "rekey-document") {
			const doc = held.get(write.from);
			if (doc) held.set(write.to, { ...doc, id: write.to });
			continue;
		}
		if (write.kind !== "update-document") continue;
		const before = held.get(write.document.id);
		const after = write.document;
		if (
			!before ||
			(before.position.block === after.position.block &&
				before.position.offset === after.position.offset)
		)
			continue;
		moves.push({
			id: after.id,
			from: { position: before.position, progress: before.progress },
			to: { position: after.position, progress: after.progress },
			at: after.positionChangedAt,
		});
	}
	return moves;
}

/** `gen-1` from `gen-1.42`; null before the first sync. */
export function generationOf(cursor: string | null): string | null {
	if (!cursor) return null;
	const dot = cursor.lastIndexOf(".");
	return dot > 0 ? cursor.slice(0, dot) : null;
}

function unavailable(failure: SyncFailure): SyncOutcome {
	if (failure.kind === "error")
		return {
			status: "unavailable",
			reason: "error",
			detail: `${failure.status} ${failure.error}`.trim(),
		};
	if (failure.kind === "not-plus" && failure.plusEnded)
		return {
			status: "unavailable",
			reason: "not-plus",
			plusEnded: failure.plusEnded,
		};
	return { status: "unavailable", reason: failure.kind };
}
