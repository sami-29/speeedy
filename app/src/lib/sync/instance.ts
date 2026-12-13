import { readPlan, snapshotHasFeature } from "@speeedy/contracts";
import type { FirstSyncAnswer } from "@speeedy/sync";
import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import { library } from "../library/instance.ts";
import { createLibraryPort } from "../library/port.ts";
import { connectLibrary } from "./changes.ts";
import {
	createSyncController,
	type PageEvents,
	type SyncController,
	type SyncGate,
} from "./controller.ts";
import { runSync, type SyncOutcome } from "./engine.ts";
import { readConsent } from "./transport.ts";

// The page's one Sync. The (app) layout starts it; it reads the plan and the Account's consent
// first, so a reader who is signed out, on Free or has not agreed costs one plan request and
// nothing is stored on their device.

/** The cursor of this device's last successful pass. Written only after one. */
export const SYNC_CURSOR_KEY = "speeedy.sync-cursor";

export type SyncEvent =
	| { kind: "gate"; gate: SyncGate }
	| { kind: "question"; documents: number }
	| { kind: "outcome"; outcome: SyncOutcome };

const listeners = new Set<(event: SyncEvent) => void>();
const emit = (event: SyncEvent) => {
	for (const listener of listeners) listener(event);
};

/** Hears the gate, First sync's question and every pass. Returns a function that stops. */
export function onSync(listener: (event: SyncEvent) => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Signed in, Plus includes Sync, and the Account's answer to the consent screen. */
export async function readGate(fetcher: typeof fetch): Promise<SyncGate> {
	const plan = await readPlan((path) => fetcher(path));
	if (!snapshotHasFeature(plan, "sync")) return "off";
	const consent = await readConsent(fetcher);
	if (consent === "on") return "on";
	return consent === null ? "ask" : "off";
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
			const gate = await readGate(fetch);
			emit({ kind: "gate", gate });
			return gate;
		},
		pass: ({ cursor, firstSyncAnswer }) =>
			runSync({
				port: createLibraryPort(library()),
				cursor,
				firstSyncAnswer,
			}),
		cursor: {
			read: () => {
				const saved = readJson(storage, SYNC_CURSOR_KEY);
				return typeof saved === "string" ? saved : null;
			},
			write: (cursor) => writeJson(storage, SYNC_CURSOR_KEY, cursor),
		},
		timers: {
			after: (ms, callback) => window.setTimeout(callback, ms),
			cancel: (handle) => window.clearTimeout(handle),
		},
		page: browserPage,
		onQuestion: (documents) => emit({ kind: "question", documents }),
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
 * answers the consent screen, or signs out.
 */
export function restartSync(): Promise<SyncGate> {
	controller?.stop();
	disconnect?.();
	controller = undefined;
	disconnect = undefined;
	return startSync();
}
