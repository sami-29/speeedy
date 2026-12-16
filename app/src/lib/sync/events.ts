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
	| { kind: "download"; progress: DownloadProgress };

/** What the account page shows of Sync: room used, the last document kept here, downloads. */
export type SyncSummary = {
	/** Bytes of text the account holds, from the last pass; null before one. */
	usedBytes: number | null;
	/** Why the last new document the account would not take stays on this device. */
	keptHere: KeptHere["reason"] | null;
	/** Texts still downloading, or null when none are. */
	download: DownloadProgress | null;
};

let summary: SyncSummary = { usedBytes: null, keptHere: null, download: null };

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
	if (event.kind === "outcome" && event.outcome.status === "synced") {
		const kept = event.outcome.keptHere.at(-1)?.reason;
		summary = {
			...summary,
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
