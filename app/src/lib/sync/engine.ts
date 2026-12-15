import type { Position } from "@speeedy/contracts";
import {
	type DeviceState,
	type FirstSyncAnswer,
	type LocalWrite,
	SYNCED_SETTINGS,
	type SyncDocument,
	syncDevice,
	syncFields,
} from "@speeedy/sync";
import {
	announceDocument,
	downloadText,
	isSyncFailure,
	pullAll,
	pushSync,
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
	/** Applies the merge's writes, in order. */
	applyWrites(writes: readonly LocalWrite[]): Promise<void>;
	/** A document's text on this device, or null when it holds none. */
	textOf(id: string): Promise<string | null>;
	/** Stores a document downloaded from the account, with its text. */
	/** `owner`: the Account it was downloaded for, which owns it on this device. */
	receive(document: SyncDocument, text: string, owner?: string): Promise<void>;
	/** A fresh document ID, for a document that has to be uploaded again. */
	newId(): string;
	now(): number;
};

/** Where a document was read to, and how far through it that is. */
export type Place = { position: Position; progress: number };

/** A document whose Position this pass moved: read further (or back) on another device. */
export type PositionMove = { id: string; from: Place; to: Place };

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
			downloaded: number;
			/** Documents the server would not take this pass; the next pass re-runs them. */
			refused: number;
			/** Positions another device moved, so an open document can say so. */
			moved: PositionMove[];
			/**
			 * How long until the earliest new import this pass left held may go up; null when
			 * none was held.
			 */
			holdLeftMs: number | null;
	  }
	| {
			status: "unavailable";
			/**
			 * `account-changed`: the session is now another Account's (a sign-in in another
			 * tab, say). Nothing moved; Sync starts again for whoever is signed in.
			 */
			reason:
				| "offline"
				| "signed-out"
				| "not-plus"
				| "sync-off"
				| "error"
				| "account-changed";
			detail?: string;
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

export async function runSync({
	port,
	fetcher = fetch,
	cursor,
	firstSyncAnswer,
	account,
	otherAccount,
	sendHeld,
	syncedSettings = SYNCED_SETTINGS,
}: SyncPass): Promise<SyncOutcome> {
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

	// Texts go up before the records that name them: the server refuses a document whose text
	// it does not hold yet, and accepts the push only once the hashes line up.
	let uploaded = 0;
	const deviceDocs = new Map(
		merged.device.documents.map((each) => [each.id, each]),
	);
	for (const id of merged.push.uploads) {
		const text = await port.textOf(id);
		if (text === null) continue;
		const document = deviceDocs.get(id);
		if (!document) continue;
		// Only what the account keeps: who owns it here, and who chose what, stay here.
		const announced = await announceDocument(
			fetcher,
			syncFields(document),
			new TextEncoder().encode(text).length,
			pinned,
		);
		if (isSyncFailure(announced)) return unavailable(announced);
		if (announced.status !== "upload") continue;
		const put = await uploadText(fetcher, id, text, pinned);
		if (put !== true) return unavailable(put);
		uploaded++;
	}

	const pushed = await pushSync(fetcher, merged.push, pinned);
	if (isSyncFailure(pushed)) return unavailable(pushed);

	await port.applyWrites(merged.writes);
	const moved = positionMoves(device, merged.writes);

	// Downloads come last: the records are already in the Library, so an interrupted download
	// leaves a document without text (which the next pass fills) rather than a lost record.
	let downloaded = 0;
	const documents = new Map(
		merged.server.documents.map((document) => [document.id, document]),
	);
	for (const id of merged.downloads) {
		const document = documents.get(id);
		if (!document) continue;
		const text = await downloadText(fetcher, id, pinned);
		if (text === null) continue;
		await port.receive(document, text, account);
		downloaded++;
	}

	return {
		status: "synced",
		cursor: pushed.cursor,
		writes: merged.writes.length,
		uploaded,
		downloaded,
		refused: pushed.refused.length,
		moved,
		holdLeftMs:
			merged.holdEnds === null ? null : Math.max(0, merged.holdEnds - now),
	};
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

function unavailable(failure: {
	kind:
		| "offline"
		| "signed-out"
		| "not-plus"
		| "sync-off"
		| "account-changed"
		| "error";
	status?: number;
	error?: string;
}): SyncOutcome {
	const detail =
		failure.kind === "error"
			? `${failure.status ?? "?"} ${failure.error ?? ""}`.trim()
			: undefined;
	return { status: "unavailable", reason: failure.kind, detail };
}
