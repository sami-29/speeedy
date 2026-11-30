// The moment a Session is over and in the Library. A screen that depends on the Sessions,
// as the micro-surveys do, hears it here without the recorder knowing who listens.

const listeners = new Set<() => void>();

/** Calls `listener` after each Session is saved. Returns the way to stop. */
export function onSessionSaved(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function sessionSaved(): void {
	for (const listener of [...listeners]) listener();
}
