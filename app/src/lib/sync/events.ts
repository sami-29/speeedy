import type { SyncGate } from "./controller.ts";
import type { SyncOutcome } from "./engine.ts";

// What the page's Sync tells the screens around it. Kept apart from `instance.ts`, so a
// screen can listen without loading the engine.

export type SyncEvent =
	| { kind: "gate"; gate: SyncGate }
	| { kind: "question"; documents: number }
	| { kind: "outcome"; outcome: SyncOutcome };

const listeners = new Set<(event: SyncEvent) => void>();
/** The last gate read, for a screen that starts listening after it. */
let gate: SyncEvent | undefined;

export function emitSync(event: SyncEvent): void {
	if (event.kind === "gate") gate = event;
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
