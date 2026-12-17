import type { FirstSyncAnswer } from "@speeedy/sync";
import type { SyncOutcome } from "./engine.ts";
import {
	createSyncQueue,
	type DirtyReason,
	type QueueTimers,
} from "./queue.ts";

// When Sync runs on this device (ticket 54). Nothing runs, and nothing is stored, until the
// gate says the reader is signed in to an Account with Plus that has agreed to Sync. Then:
// - a change the reader makes flags the device and pushes, except a Position saved while
//   playing, which only flags: the pause that follows pushes it;
// - a new import is held by the Library itself (`IMPORT_HOLD_MS` in library/store.ts), so
//   the reader can still keep it on this device only: every pass leaves it out until its
//   hold ends, and a pass that left one held runs again then;
// - the page hiding or going away pushes whatever is flagged, held imports included;
// - the app opening, a document opening and the tab showing again pull.
// A pass always does both (pull, merge, push), so "push" and "pull" differ only in what
// asks for one. Every changed record the merge finds newer than the account's goes up in
// that one pass, so ten Position saves become one upload of the latest.

/**
 * `on`: signed in, Plus includes Sync, and the Account agreed to it. `ask`: signed in with
 * Plus, and the Account has never answered the consent screen. `off`: anything else.
 */
export type SyncGate = "on" | "ask" | "off";

/**
 * The gate, and the signed-in Account it was read for: null when signed out, undefined when
 * it could not tell (offline, say).
 */
export type GateReading = {
	gate: SyncGate;
	account: string | null | undefined;
};

/** The cursor of this device's last successful pass, and the Account it synced with. */
export type SavedCursor = { account: string | null; cursor: string };

/** A record changed. `position` is a Position saved while reading, which only flags. */
export type ChangeReason = DirtyReason | "position";

/** The page's comings and goings, so a test can stand in for `document` and `window`. */
export type PageEvents = {
	/** Watches the page; returns a function that stops watching. */
	watch(handlers: { hidden(): void; visible(): void }): () => void;
};

export type SyncControllerOptions = {
	gate: () => Promise<GateReading>;
	/**
	 * Which Accounts this device has known. Told who is signed in at every gate reading, and
	 * when that reading was taken, so the Library stamps what is made from then on with that
	 * Account and keeps a newer reading over a slow one.
	 */
	device: {
		signedIn(account: string | null, at: number): Promise<void>;
		accountsSeen(): Promise<string[]>;
	};
	/** The clock a reading is stamped with. `Date.now` by default. */
	now?: () => number;
	/**
	 * One pass of the engine, from this cursor, with First sync's answer when there is one.
	 * `otherAccount` when another Account was signed in on this device before.
	 */
	pass: (input: {
		cursor: string | null;
		firstSyncAnswer?: FirstSyncAnswer;
		/** The Account signed in. */
		account?: string;
		/** Another Account that was signed in on this device before. */
		otherAccount?: string;
		/** The page is going away: held imports go up in this pass. */
		sendHeld?: boolean;
	}) => Promise<SyncOutcome>;
	/** Where the device keeps the cursor of its last successful pass, with its Account. */
	cursor: { read(): SavedCursor | null; write(saved: SavedCursor): void };
	timers: QueueTimers;
	page: PageEvents;
	/**
	 * First sync found documents the account lacks: the reader is asked what to do. With
	 * `otherAccount`, they may be another Account's, so keeping them here is the default.
	 */
	onQuestion?: (documents: number, otherAccount: boolean) => void;
	onOutcome?: (outcome: SyncOutcome) => void;
	/**
	 * The server answered for another Account than this one: this controller has stopped, and
	 * Sync must start again for whoever is signed in now.
	 */
	onAccountChanged?: () => void;
};

export type SyncController = {
	/** Reads the gate once; when it is `on`, watches the page and pulls. */
	start(): Promise<SyncGate>;
	changed(reason: ChangeReason): void;
	/** Pulls now (a document opened), or joins the pass already running. */
	pull(): Promise<SyncOutcome | null>;
	/**
	 * Holds every push until the returned function is called, except the one the page sends
	 * as it goes away. The Library's Undo holds a delete this way for its 5 seconds.
	 */
	hold(): () => void;
	/** The reader's answer to First sync's question: runs the pass with it. */
	answer(answer: FirstSyncAnswer): Promise<SyncOutcome | null>;
	stop(): void;
	/**
	 * One last pass, then stops and waits until nothing runs. The outcome of the last pass
	 * that ran; null when Sync is not on, or still waits for First sync's answer.
	 */
	finish(): Promise<SyncOutcome | null>;
};

/** How long a gate reading holds while the page is away. */
export const GATE_STALE_MS = 5 * 60_000;

export function createSyncController(
	options: SyncControllerOptions,
): SyncController {
	const now = options.now ?? Date.now;
	let starting: Promise<SyncGate> | undefined;
	let active = false;
	let stopped = false;
	/** A change since the last pass read the Library. */
	let flagged = false;
	let running = false;
	let holds = 0;
	/** A push asked for while held. */
	let deferred = false;
	/** First sync asked its question and the reader has not answered. */
	let asking = false;
	let firstSyncAnswer: FirstSyncAnswer | undefined;
	let unwatch: (() => void) | undefined;
	/** The Account the gate was read for. */
	let account: string | null = null;
	/** The page is going away: the next pass sends held imports too. */
	let leaving = false;
	/** The pass to run when the import a pass left held may go up. */
	let followUp: number | undefined;

	const run = async (): Promise<SyncOutcome> => {
		const startedAt = now();
		running = true;
		// The pass reads the Library from here on: a change after this is flagged again.
		flagged = false;
		// A cursor another Account left on this device is not this Account's place: its First
		// sync runs (review M3).
		const saved = options.cursor.read();
		const theirs = saved !== null && saved.account !== account;
		const sendHeld = leaving;
		leaving = false;
		let otherAccount: string | undefined;
		let outcome: SyncOutcome;
		try {
			// What was made signed out is asked about when someone else used this device: an
			// Account it has known, or the one whose cursor is here, which a Library from before
			// `accountsSeen` was kept may be all that says so.
			otherAccount =
				(await options.device.accountsSeen()).find(
					(each) => each !== account,
				) ?? (theirs && saved.account !== null ? saved.account : undefined);
			outcome = await options.pass({
				cursor: theirs ? null : (saved?.cursor ?? null),
				...(account !== null ? { account } : {}),
				...(otherAccount !== undefined ? { otherAccount } : {}),
				...(firstSyncAnswer ? { firstSyncAnswer } : {}),
				...(sendHeld ? { sendHeld } : {}),
			});
		} catch (error) {
			outcome = {
				status: "unavailable",
				reason: "error",
				detail: error instanceof Error ? error.message : String(error),
			};
		} finally {
			running = false;
		}
		if (outcome.status === "synced") {
			options.cursor.write({ account, cursor: outcome.cursor });
			firstSyncAnswer = undefined;
			if (outcome.holdLeftMs !== null) {
				// A new import is still held: leaving the page sends it, and so does this timer.
				flagged = true;
				if (followUp !== undefined) options.timers.cancel(followUp);
				followUp = options.timers.after(outcome.holdLeftMs, () => {
					followUp = undefined;
					push("import");
				});
			}
		} else {
			// Nothing reached the account: whatever was flagged still is.
			flagged = true;
			if (outcome.status === "question") {
				asking = true;
				options.onQuestion?.(outcome.documents, otherAccount !== undefined);
			}
		}
		if (outcome.status === "unavailable" && outcome.reason === "signed-out") {
			// No one is signed in now: what is made from here on is nobody's.
			await options.device.signedIn(null, startedAt).catch(() => undefined);
		}
		options.onOutcome?.(outcome);
		if (
			outcome.status === "unavailable" &&
			outcome.reason === "account-changed" &&
			!stopped
		) {
			controller.stop();
			options.onAccountChanged?.();
		}
		return outcome;
	};

	const queue = createSyncQueue({ run, timers: options.timers });
	const live = () => active && !stopped;

	const push = (reason: DirtyReason) => {
		if (!live() || asking) return;
		if (holds > 0) {
			deferred = true;
			return;
		}
		queue.markDirty(reason);
	};

	const pull = async (): Promise<SyncOutcome | null> => {
		if (!live() || asking) return null;
		if (holds > 0) {
			deferred = true;
			return null;
		}
		return queue.flush();
	};

	const hidden = () => {
		// The page may not come back: send what is flagged now, held or not.
		if (!live() || asking || !flagged) return;
		leaving = true;
		queue.markDirty("pagehide");
	};

	/** When the last gate reading was asked for, and the Account it found. */
	let lastReading = 0;
	let readFor: string | null | undefined;

	/** Reads the gate again. Another Account, or none, signed in: this controller stops. */
	const readAgain = async () => {
		const readAt = now();
		lastReading = readAt;
		const reading = await options.gate();
		if (stopped || reading.account === undefined) return;
		await options.device.signedIn(reading.account, readAt);
		if (reading.account !== readFor) {
			controller.stop();
			options.onAccountChanged?.();
		}
	};

	const visible = () => {
		// Back before the page-leaving pass ran: held imports wait out their hold.
		leaving = false;
		// Away long enough for a session to lapse or another tab to sign in: whoever made
		// what comes next is read again before it is stamped.
		if (now() - lastReading > GATE_STALE_MS) {
			void readAgain().then(() => {
				if (live()) void pull();
			});
			return;
		}
		if (live()) void pull();
	};

	const controller: SyncController = {
		start() {
			const readAt = now();
			starting ??= options.gate().then(async (reading) => {
				const { gate } = reading;
				lastReading = readAt;
				readFor = reading.account;
				if (reading.account !== undefined)
					await options.device.signedIn(reading.account, readAt);
				if (stopped || !reading.account) return gate;
				// Signed in, whatever the gate: a page that comes back reads it again.
				unwatch = options.page.watch({ hidden, visible });
				if (gate !== "on") return gate;
				account = reading.account;
				active = true;
				void pull();
				return gate;
			});
			return starting;
		},
		changed(reason) {
			if (!live()) return;
			flagged = true;
			if (reason === "position") {
				// Saved while playing: the pause pushes it. A pass reading the Library right
				// now may have missed it, so that one runs again.
				if (running) queue.markDirty("pause");
				return;
			}
			push(reason);
		},
		pull,
		hold() {
			holds++;
			let released = false;
			return () => {
				if (released) return;
				released = true;
				holds--;
				if (holds === 0 && deferred) {
					deferred = false;
					push("delete");
				}
			};
		},
		async answer(answer) {
			if (!live()) return null;
			firstSyncAnswer = answer;
			asking = false;
			return queue.flush();
		},
		async finish() {
			// A delete that can still be undone holds no last pass: the merge leaves it out.
			const last = live() && !asking ? await queue.flush() : null;
			controller.stop();
			// A change during that pass has it run again at once: that one is the last.
			return (await queue.idle()) ?? last;
		},
		stop() {
			stopped = true;
			active = false;
			queue.stop();
			if (followUp !== undefined) options.timers.cancel(followUp);
			followUp = undefined;
			unwatch?.();
			unwatch = undefined;
		},
	};
	return controller;
}
