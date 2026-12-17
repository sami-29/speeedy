import type { SyncOutcome } from "./engine.ts";

// When Sync runs, and how it backs off when it cannot. A pass is never scheduled twice: the
// events that change records only mark the device dirty, and one flush sends everything that
// is flagged (ticket 54). Failures retry on a ladder that doubles from 30 s to 30 min and
// resets the moment a pass succeeds.

/** The reader actions that leave records to send. Kept for telemetry and for tests to name. */
export type DirtyReason =
	| "pause"
	| "session-end"
	| "import"
	| "delete"
	| "rename"
	| "settings"
	| "pagehide";

/** A timer the queue can be tested through: a real one in the app, a fake one in a test. */
export type QueueTimers = {
	/** Runs `callback` once, `ms` from now, and returns a handle to cancel it. */
	after(ms: number, callback: () => void): number;
	cancel(handle: number): void;
};

export type SyncQueue = {
	/** Flags records as changed and starts a flush. Cheap to call on every event. */
	markDirty(reason: DirtyReason): void;
	/** Runs a pass now, or joins the one already running. */
	flush(): Promise<SyncOutcome | null>;
	/** Settles with the outcome of the pass in flight, or null when none is. */
	idle(): Promise<SyncOutcome | null>;
	/** Whether a pass is in flight or a retry is waiting. */
	readonly busy: boolean;
	/** Cancels any pending retry. The queue can be marked dirty again afterwards. */
	stop(): void;
};

export type SyncQueueOptions = {
	/** One pass. Its own failures are `unavailable` outcomes, not rejections. */
	run: () => Promise<SyncOutcome>;
	timers: QueueTimers;
	/** The first retry, in milliseconds. Doubles from here. */
	firstDelayMs?: number;
	/** The longest wait between retries. */
	maxDelayMs?: number;
};

export const FIRST_RETRY_MS = 30_000;
export const MAX_RETRY_MS = 30 * 60_000;

/** The wait before attempt `attempt` (1 is the first retry): 30 s, 60 s, … capped at 30 min. */
export function retryDelay(
	attempt: number,
	firstDelayMs = FIRST_RETRY_MS,
	maxDelayMs = MAX_RETRY_MS,
): number {
	const doubling = firstDelayMs * 2 ** Math.max(0, attempt - 1);
	return Math.min(doubling, maxDelayMs);
}

export function createSyncQueue({
	run,
	timers,
	firstDelayMs = FIRST_RETRY_MS,
	maxDelayMs = MAX_RETRY_MS,
}: SyncQueueOptions): SyncQueue {
	let running: Promise<SyncOutcome> | null = null;
	let retry: number | null = null;
	let attempts = 0;
	/** A change arrived while a pass was running: run once more when it finishes. */
	let again = false;
	let stopped = false;

	const clearRetry = () => {
		if (retry !== null) {
			timers.cancel(retry);
			retry = null;
		}
	};

	const schedule = (delayMs: number) => {
		clearRetry();
		retry = timers.after(delayMs, () => {
			retry = null;
			void flush();
		});
	};

	async function flush(): Promise<SyncOutcome | null> {
		// Asking for a pass while one runs joins it. Only a change asks for a second look, so
		// only markDirty sets `again`.
		if (running) return running;
		if (stopped) return null;
		clearRetry();
		running = run();
		const outcome = await running;
		running = null;

		if (outcome.status === "synced") {
			attempts = 0;
		} else if (outcome.status === "unavailable") {
			// A signed-out session or an account without Plus is not a transient failure: the
			// next sign-in marks the device dirty, so retrying would only spend the battery.
			if (outcome.reason === "offline" || outcome.reason === "error") {
				attempts++;
				schedule(retryDelay(attempts, firstDelayMs, maxDelayMs));
			}
		}
		// "question" waits for the reader's answer; nothing retries behind their back.

		if (again && !stopped) {
			again = false;
			return flush();
		}
		return outcome;
	}

	return {
		markDirty() {
			if (stopped) return;
			if (running) {
				// The pass in flight read the records before this change: run once more after it.
				again = true;
				return;
			}
			// A waiting retry reads fresh state, so it carries this change on its own.
			if (retry !== null) return;
			void flush();
		},
		flush,
		idle: async () => running,
		get busy() {
			return running !== null || retry !== null;
		},
		stop() {
			stopped = true;
			again = false;
			clearRetry();
		},
	};
}
