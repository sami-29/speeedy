import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import type { SyncGate } from "./controller.ts";
import type {
	DownloadProgress,
	KeptHere,
	PositionMove,
	SyncOutcome,
} from "./engine.ts";

// What the page's Sync tells the screens around it. Kept apart from `instance.ts`, so a
// screen can listen without loading the engine.

export type SyncEvent =
	/** `account`: the Account it was read for; null signed out, undefined when unknown. */
	| { kind: "gate"; gate: SyncGate; account: string | null | undefined }
	| { kind: "question"; documents: number; otherAccount: boolean }
	| { kind: "outcome"; outcome: SyncOutcome }
	/** Texts downloading in the background after a pass (ticket 55). */
	| { kind: "download"; progress: DownloadProgress }
	/** The status line changed without a pass: the reader signed out here. */
	| { kind: "status" };

/**
 * Why Sync is not running here now, for the account page's one status line (ticket 56):
 * Speeedy could not be reached, Plus ended (with its dates when the server gave them), this
 * device was signed out, or the app is too old for the server.
 */
export type SyncProblem =
	| { kind: "unreachable" }
	| { kind: "plus-ended"; endedAt: number; keptUntil: number }
	| { kind: "signed-out" }
	| { kind: "update" };

/** What the account page shows of Sync: room used, the last document kept here, downloads. */
export type SyncSummary = {
	/** When a pass last finished on this page; null before one (see `savedStatus`). */
	lastSyncedAt: number | null;
	/** Why the last pass did not finish, or null when it did. */
	problem: SyncProblem | null;
	/** Bytes of text the account holds, from the last pass; null before one. */
	usedBytes: number | null;
	/** Why the last new document the account would not take stays on this device. */
	keptHere: KeptHere["reason"] | null;
	/** Texts still downloading, or null when none are. */
	download: DownloadProgress | null;
};

/**
 * The Account this device last synced for and when, kept across visits: the account page
 * shows "Last synced …", and a device signed out from elsewhere knows it was syncing.
 */
export const SYNC_STATUS_KEY = "speeedy.sync-status";

export type SavedStatus = { account: string; lastSyncedAt: number };

/** The saved status, or null for anything else in its place. */
export function savedStatus(): SavedStatus | null {
	const value = readJson(deviceStorage(), SYNC_STATUS_KEY);
	if (!value || typeof value !== "object") return null;
	const { account, lastSyncedAt } = value as Partial<SavedStatus>;
	return typeof account === "string" &&
		typeof lastSyncedAt === "number" &&
		Number.isFinite(lastSyncedAt)
		? { account, lastSyncedAt }
		: null;
}

/**
 * Forgets that this device was syncing: the reader signed out here on purpose, so no "You
 * were signed out on this device" line follows.
 */
export function forgetSyncStatus(): void {
	deviceStorage()?.removeItem(SYNC_STATUS_KEY);
	summary = { ...summary, lastSyncedAt: null, problem: null };
	for (const listener of listeners) listener({ kind: "status" });
}

let summary: SyncSummary = {
	lastSyncedAt: null,
	problem: null,
	usedBytes: null,
	keptHere: null,
	download: null,
};

/** The status line's problem for a pass that could not run; null when none applies. */
function problemOf(outcome: SyncOutcome): SyncProblem | null {
	if (outcome.status !== "unavailable") return null;
	switch (outcome.reason) {
		case "offline":
		case "error":
			return { kind: "unreachable" };
		case "update":
			return { kind: "update" };
		case "signed-out":
			return { kind: "signed-out" };
		case "not-plus":
			return outcome.plusEnded
				? { kind: "plus-ended", ...outcome.plusEnded }
				: null;
		default:
			return null;
	}
}

/** Whether Sync runs on this page: its last gate reading was `on`. */
export function syncIsOn(): boolean {
	return gate?.kind === "gate" && gate.gate === "on";
}

/** The latest summary, for a screen that starts listening after the pass. */
export function syncSummary(): SyncSummary {
	return summary;
}

const listeners = new Set<(event: SyncEvent) => void>();
/** The last gate read, for a screen that starts listening after it. */
let gate: SyncEvent | undefined;

/**
 * Positions Sync moved since the page loaded and no reader has shown yet, by document: the
 * first pass often lands before /reader opens the document it moved.
 */
const moves = new Map<string, PositionMove>();

export function emitSync(event: SyncEvent): void {
	if (event.kind === "gate") gate = event;
	if (event.kind === "download")
		summary = {
			...summary,
			download:
				event.progress.done < event.progress.total ? event.progress : null,
		};
	if (event.kind === "outcome" && event.outcome.status === "unavailable")
		summary = { ...summary, problem: problemOf(event.outcome) };
	if (event.kind === "outcome" && event.outcome.status === "synced") {
		const kept = event.outcome.keptHere.at(-1)?.reason;
		const lastSyncedAt = Date.now();
		const account = gate?.kind === "gate" ? gate.account : undefined;
		if (typeof account === "string")
			writeJson(deviceStorage(), SYNC_STATUS_KEY, { account, lastSyncedAt });
		summary = {
			...summary,
			lastSyncedAt,
			problem: null,
			usedBytes: event.outcome.usedBytes,
			keptHere: kept ?? summary.keptHere,
		};
		for (const move of event.outcome.moved) {
			// Moved twice: from where this device last had it, to the latest.
			const earlier = moves.get(move.id);
			moves.set(move.id, earlier ? { ...move, from: earlier.from } : move);
		}
	}
	for (const listener of listeners) listener(event);
}

/**
 * Hears the gate, First sync's question and every pass, starting with the last gate read.
 * Returns a function that stops.
 */
export function onSync(listener: (event: SyncEvent) => void): () => void {
	listeners.add(listener);
	if (gate) listener(gate);
	return () => {
		listeners.delete(listener);
	};
}

/** The move Sync made to this document's Position that no reader has shown yet, once. */
export function takeMove(id: string): PositionMove | undefined {
	const move = moves.get(id);
	moves.delete(id);
	return move;
}
