import type { SyncGate } from "./controller.ts";
import type { PositionMove, SyncOutcome } from "./engine.ts";

// What the page's Sync tells the screens around it. Kept apart from `instance.ts`, so a
// screen can listen without loading the engine.

export type SyncEvent =
	/** `account`: the Account it was read for; null signed out, undefined when unknown. */
	| { kind: "gate"; gate: SyncGate; account: string | null | undefined }
	| { kind: "question"; documents: number; otherAccount: boolean }
	| { kind: "outcome"; outcome: SyncOutcome };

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
	if (event.kind === "outcome" && event.outcome.status === "synced") {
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
