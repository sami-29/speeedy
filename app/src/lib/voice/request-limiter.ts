import { MAX_VOICE_IN_FLIGHT } from "@speeedy/contracts";
import { onSignedInChange } from "../account/signed-in.ts";

/** A sentence being made, and a signal for each reader of it, aborted once that one has left. */
export type Making<T> = { made: Promise<T>; readers: AbortSignal[] };

/**
 * The Server Voice requests of one Sign-in on this device. A sentence belongs to the Sign-in it
 * was asked under, and is sent on that Sign-in's cookie only: a sign-in, a sign-out or a refused
 * Sign-in ends it, and with it every sentence still waiting for a place.
 */
export type SignInRequests<T> = {
	ended: AbortSignal;
	/** Sentences being made or saved, by key, so a second reader of one shares its request. */
	making: Map<string, Making<T>>;
	/**
	 * Until this time (`Date.now`) the Worker has asked not to be asked: sentences go to a
	 * Device Voice without a request.
	 */
	restingUntil: number;
	/**
	 * Resolves once this caller holds a place. Places go out by `turn`, lowest first, and in the
	 * order asked within a turn. Rejects when `signal` aborts, and then holds no place.
	 */
	take(turn: number, signal: AbortSignal): Promise<void>;
	/** Gives up a place: to the first sentence in line, if one is waiting. */
	release(): void;
	/**
	 * No place goes out for `ms`: the Worker refused a request because another tab or device
	 * holds the Account's places, and would refuse the next one too. Then the line is served
	 * in its order, so the refused sentence, back in line at once, keeps its turn.
	 */
	pause(ms: number): void;
};

export type Limiter<T> = {
	readonly current: SignInRequests<T>;
	/** Ends `ended`, if it is still the current Sign-in's. */
	end(ended: SignInRequests<T>): void;
};

/** A new Sign-in's requests, and the way to end them. */
function newSignIn<T>(): [SignInRequests<T>, () => void] {
	const controller = new AbortController();
	const line: { turn: number; grant: () => void }[] = [];
	let held = 0;
	let pause: ReturnType<typeof setTimeout> | undefined;
	const serve = () => {
		while (pause === undefined && held < MAX_VOICE_IN_FLIGHT) {
			const next = line.shift();
			if (!next) return;
			held++;
			next.grant();
		}
	};
	const requests: SignInRequests<T> = {
		ended: controller.signal,
		making: new Map(),
		restingUntil: 0,
		take(turn, signal) {
			signal.throwIfAborted();
			if (pause === undefined && held < MAX_VOICE_IN_FLIGHT) {
				held++;
				return Promise.resolve();
			}
			return new Promise((resolve, reject) => {
				const waiting = {
					turn,
					grant: () => {
						signal.removeEventListener("abort", stop);
						resolve();
					},
				};
				const stop = () => {
					line.splice(line.indexOf(waiting), 1);
					reject(signal.reason);
				};
				const after = line.findIndex((each) => each.turn > turn);
				line.splice(after === -1 ? line.length : after, 0, waiting);
				signal.addEventListener("abort", stop, { once: true });
			});
		},
		release() {
			held--;
			serve();
		},
		pause(ms) {
			clearTimeout(pause);
			pause = setTimeout(() => {
				pause = undefined;
				serve();
			}, ms);
		},
	};
	return [requests, () => controller.abort(new Error("ended"))];
}

/**
 * One per Account on this device: the voice renderers share it. Ends the current Sign-in's
 * requests on every sign-in change, and when the page comes back from the back/forward cache,
 * where it could not hear one.
 */
export function createLimiter<T>(): Limiter<T> {
	let [current, endCurrent] = newSignIn<T>();
	const limiter: Limiter<T> = {
		get current() {
			return current;
		},
		end(ended) {
			if (ended !== current) return;
			const endIt = endCurrent;
			[current, endCurrent] = newSignIn();
			endIt();
		},
	};
	onSignedInChange(() => limiter.end(current));
	globalThis.addEventListener?.("pageshow", (event) => {
		if ((event as PageTransitionEvent).persisted) limiter.end(current);
	});
	return limiter;
}
