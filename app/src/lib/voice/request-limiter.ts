import { MAX_VOICE_IN_FLIGHT } from "@speeedy/contracts";
import { onSignedInChange } from "../account/signed-in.ts";

/**
 * The signed-in Account's Server Voice requests in one session. A sentence belongs to the
 * session it was asked for in, and is sent on that session's cookie only: a sign-in, a sign-out
 * or a refused session ends it, and with it every sentence still waiting for a place.
 */
export type Session<T> = {
	ended: AbortSignal;
	/** Sentences being made or saved, by key, so a second reader of one shares its request. */
	making: Map<string, Promise<T>>;
	/** Every place is taken: the Worker would refuse another request. */
	readonly full: boolean;
	/** How many sentences are waiting for a place. */
	readonly waiting: number;
	take(): void;
	release(): void;
	/** Resolves when a request ends, so a place may be free. Rejects when `signal` aborts. */
	untilFreed(signal: AbortSignal): Promise<void>;
};

export type Limiter<T> = {
	readonly session: Session<T>;
	/** Ends `ended`, if it is still the current session. */
	end(ended: Session<T>): void;
	/** Settles with `work`, but never before the work passed in ahead of it. */
	inOrder<W>(work: Promise<W>): Promise<W>;
};

/** A new session, and the way to end it. */
function newSession<T>(): [Session<T>, () => void] {
	const controller = new AbortController();
	const waiting = new Set<() => void>();
	let inFlight = 0;
	const session: Session<T> = {
		ended: controller.signal,
		making: new Map(),
		get full() {
			return inFlight >= MAX_VOICE_IN_FLIGHT;
		},
		get waiting() {
			return waiting.size;
		},
		take() {
			inFlight++;
		},
		release() {
			inFlight--;
			const woken = [...waiting];
			waiting.clear();
			for (const wake of woken) wake();
		},
		untilFreed(signal) {
			return new Promise((resolve, reject) => {
				signal.throwIfAborted();
				const wake = () => {
					signal.removeEventListener("abort", stop);
					resolve();
				};
				const stop = () => {
					waiting.delete(wake);
					reject(signal.reason);
				};
				waiting.add(wake);
				signal.addEventListener("abort", stop, { once: true });
			});
		},
	};
	return [session, () => controller.abort(new Error("ended"))];
}

/** One per Account on this device: the voice renderers share it. Ends its session on every sign-in change. */
export function createLimiter<T>(): Limiter<T> {
	let [session, endSession] = newSession<T>();
	let last: Promise<unknown> = Promise.resolve();
	const limiter: Limiter<T> = {
		get session() {
			return session;
		},
		end(ended) {
			if (ended !== session) return;
			const endIt = endSession;
			[session, endSession] = newSession();
			endIt();
		},
		inOrder(work) {
			const before = last;
			// Never rejects: one failed step would otherwise fail every step asked after it,
			// and Server Voice would stop for the rest of the page's life.
			last = work.then(
				() => before,
				() => before,
			);
			return last.then(() => work);
		},
	};
	onSignedInChange(() => limiter.end(session));
	return limiter;
}

/** Resolves after `ms`. Rejects when `signal` aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		const stop = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", stop);
			resolve();
		}, ms);
		signal.addEventListener("abort", stop, { once: true });
	});
}
