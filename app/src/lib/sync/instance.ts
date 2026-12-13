import type { FirstSyncAnswer } from "@speeedy/sync";
import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import { library } from "../library/instance.ts";
import { createLibraryPort } from "../library/port.ts";
import { connectLibrary } from "./changes.ts";
import {
	createSyncController,
	type GateReading,
	type PageEvents,
	type SavedCursor,
	type SyncController,
	type SyncGate,
} from "./controller.ts";
import { runSync, type SyncOutcome } from "./engine.ts";
import { emitSync as emit } from "./events.ts";
import { readConsent } from "./transport.ts";

// The page's one Sync. The (app) layout starts it; it reads the plan and the Account's consent
// first, so a reader who is signed out, on Free or has not agreed costs one plan request and
// nothing is stored on their device.

/**
 * The cursor of this device's last successful pass, with the Account it synced with, so
 * another Account signing in here runs its own First sync. Written only after a pass.
 */
export const SYNC_CURSOR_KEY = "speeedy.sync-cursor";

/**
 * Signed in, Plus includes Sync, and the Account's answer to the consent screen, in one
 * request, with the Account it is for. Signed out, offline or on Free, Sync stays off.
 */
export async function readGate(fetcher: typeof fetch): Promise<GateReading> {
	const status = await readConsent(fetcher);
	if (typeof status === "string") return { gate: "off", account: null };
	const { account } = status;
	if (!status.sync) return { gate: "off", account };
	if (status.consent === "on") return { gate: "on", account };
	return { gate: status.consent === null ? "ask" : "off", account };
}

/** The saved cursor, or null for anything else in its place. */
function savedCursor(value: unknown): SavedCursor | null {
	if (!value || typeof value !== "object") return null;
	const { account, cursor } = value as Partial<SavedCursor>;
	if (typeof cursor !== "string") return null;
	if (account !== null && typeof account !== "string") return null;
	return { account, cursor };
}

const browserPage: PageEvents = {
	watch({ hidden, visible }) {
		const onVisibility = () => {
			if (document.visibilityState === "hidden") hidden();
			else visible();
		};
		window.addEventListener("pagehide", hidden);
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			window.removeEventListener("pagehide", hidden);
			document.removeEventListener("visibilitychange", onVisibility);
		};
	},
};

let controller: SyncController | undefined;
let disconnect: (() => void) | undefined;

function create(): SyncController {
	const storage = deviceStorage();
	return createSyncController({
		gate: async () => {
			const reading = await readGate(fetch);
			emit({ kind: "gate", gate: reading.gate });
			return reading;
		},
		pass: ({ cursor, firstSyncAnswer, otherAccount }) =>
			runSync({
				port: createLibraryPort(library()),
				cursor,
				firstSyncAnswer,
				otherAccount,
			}),
		cursor: {
			read: () => savedCursor(readJson(storage, SYNC_CURSOR_KEY)),
			write: (saved) => writeJson(storage, SYNC_CURSOR_KEY, saved),
		},
		timers: {
			after: (ms, callback) => window.setTimeout(callback, ms),
			cancel: (handle) => window.clearTimeout(handle),
		},
		page: browserPage,
		onQuestion: (documents, otherAccount) =>
			emit({ kind: "question", documents, otherAccount }),
		onOutcome: (outcome) => emit({ kind: "outcome", outcome }),
	});
}

/** Starts Sync for this page, once. Resolves to the gate it read. */
export function startSync(): Promise<SyncGate> {
	if (!controller) {
		controller = create();
		const running = controller;
		disconnect = connectLibrary({
			changed: (reason) => running.changed(reason),
			hold: () => running.hold(),
		});
	}
	return controller.start();
}

/** Pulls now: a document opened. Nothing before Sync has started. */
export function pullSync(): Promise<SyncOutcome | null> {
	return controller?.pull() ?? Promise.resolve(null);
}

export function answerFirstSync(
	answer: FirstSyncAnswer,
): Promise<SyncOutcome | null> {
	return controller?.answer(answer) ?? Promise.resolve(null);
}

/**
 * Forgets this page's Sync, so the next `startSync` reads the gate again: after the reader
 * answers the consent screen, turns Sync off, signs in or signs out.
 */
export function restartSync(): Promise<SyncGate> {
	controller?.stop();
	disconnect?.();
	controller = undefined;
	disconnect = undefined;
	return startSync();
}
