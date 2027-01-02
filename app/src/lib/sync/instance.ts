import type { FirstSyncAnswer } from "@speeedy/sync";
import { deviceStorage, readJson, writeJson } from "../device-storage.ts";
import { library } from "../library/instance.ts";
import { createLibraryPort } from "../library/port.ts";
import { takeSyncedListen } from "../reader/listen/synced-listen.ts";
import { takeSyncedSettings } from "../reader/synced-settings.ts";
import { retypeStoreRaw } from "../retype/instance.ts";
import { takeSyncedRetypePlaces } from "../retype/sync.ts";
import { takeSyncedThemes } from "../synced-themes.ts";
import { voiceCache } from "../voice/audio-cache.ts";
import { connectLibrary } from "./changes.ts";
import {
	createSyncController,
	type GateReading,
	type PageEvents,
	type SavedCursor,
	type SyncController,
	type SyncGate,
} from "./controller.ts";
import { downloadTexts, runSync, type SyncOutcome } from "./engine.ts";
import { emitSync as emit } from "./events.ts";
import { type RemovedLibrary, removeSyncedLibrary } from "./sign-out.ts";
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
 * request, with the Account it is for. Signed out, offline or on Free, Sync stays off; only
 * a signed-out answer says no Account is signed in.
 */
export async function readGate(fetcher: typeof fetch): Promise<GateReading> {
	const status = await readConsent(fetcher);
	if (status === "signed-out") return { gate: "off", account: null };
	if (status === "failed") return { gate: "off", account: undefined };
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
/** The texts downloading after a pass, and the Account they are for. */
let downloading:
	| { account: string; run: Promise<void>; cancel: AbortController }
	| undefined;

/**
 * After a pass, the texts of documents the account listed here download one at a time,
 * newest Position first, with their progress on the account page (ticket 55). One run at a
 * time: a run in progress already picks up what the next pass lists.
 */
function downloadInBackground(account: string): void {
	if (downloading) return;
	const cancel = new AbortController();
	const run = downloadTexts({
		port: createLibraryPort(library()),
		account,
		signal: cancel.signal,
		onProgress: (progress) => emit({ kind: "download", progress }),
	})
		.then(() => undefined)
		.catch(() => undefined)
		.finally(() => {
			if (downloading?.run === run) downloading = undefined;
			// Drop the line: what is left waits for the next pass.
			emit({ kind: "download", progress: { done: 0, total: 0 } });
		});
	downloading = { account, run, cancel };
}

/** The Account Sync runs for on this page, once its gate reads `on`; null otherwise. */
let syncingFor: string | null = null;

/**
 * Downloads one document's text now: the reader is opening it. False when it could not,
 * because the device is offline, Sync is not on here, or the account no longer has it.
 */
export async function fetchDocument(id: string): Promise<boolean> {
	if ((await startSync()) !== "on" || syncingFor === null) return false;
	const result = await downloadTexts({
		port: createLibraryPort(library()),
		account: syncingFor,
		only: id,
	}).catch(() => null);
	return result !== null && result.downloaded > 0;
}

function create(): SyncController {
	const storage = deviceStorage();
	return createSyncController({
		gate: async () => {
			const reading = await readGate(fetch);
			syncingFor =
				reading.gate === "on" && typeof reading.account === "string"
					? reading.account
					: null;
			emit({ kind: "gate", gate: reading.gate, account: reading.account });
			return reading;
		},
		device: {
			signedIn: (account, at) => library().setSignedIn(account, at),
			accountsSeen: () => library().accountsSeen(),
		},
		pass: async (input) => {
			const outcome = await runSync({
				port: createLibraryPort(library()),
				...input,
			});
			if (outcome.status === "synced" && input.account !== undefined) {
				// Reading preferences changed on another device apply from the next text opened.
				if (outcome.writes > 0) {
					await takeSyncedSettings(storage, library()).catch(() => false);
					await takeSyncedListen(storage, library()).catch(() => false);
				}
				// Every pass: themes saved before Sync knew of them are recorded here too.
				if (await takeSyncedThemes(storage, library()).catch(() => false))
					void import("../theme.svelte.ts").then(({ theme }) => theme.reload());
				await takeSyncedRetypePlaces(library(), retypeStoreRaw()).catch(
					() => false,
				);
				downloadInBackground(input.account);
			}
			return outcome;
		},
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
		onAccountChanged: () => void restartSync(),
	});
}

/** Tells this browser's other tabs that who is signed in, or what Sync may do, changed. */
const ACCOUNT_CHANNEL = "speeedy.account";
let channel: BroadcastChannel | undefined;

function accountChannel(): BroadcastChannel | undefined {
	if (channel === undefined && typeof BroadcastChannel !== "undefined") {
		channel = new BroadcastChannel(ACCOUNT_CHANNEL);
		// Another tab signed in or out: read the gate again here, so this tab's records and
		// passes follow the Account signed in now.
		channel.onmessage = () => void startOver();
	}
	return channel;
}

/** Starts Sync for this page, once. Resolves to the gate it read. */
export function startSync(): Promise<SyncGate> {
	accountChannel();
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
 * answers the consent screen, turns Sync off, signs in or signs out. The browser's other tabs
 * read it again too.
 */
export function restartSync(): Promise<SyncGate> {
	accountChannel()?.postMessage("changed");
	return startOver();
}

/**
 * Sign-out's "Also remove my synced Library from this device": a last pass, then this page's
 * Sync and its downloads stop, and only once both are still does the Library go. Follow it
 * with the sign-out, or with `resumeSync` when that does not happen. `unreachable` or
 * `audio_stuck`: nothing was removed, and Sync runs on.
 */
export async function removeLibraryHere(
	account: string,
): Promise<RemovedLibrary | "unreachable" | "audio_stuck"> {
	const last = await controller?.finish();
	downloading?.cancel.abort();
	await downloading?.run;
	const removed =
		last?.status === "unavailable"
			? "unreachable"
			: await removeSyncedLibrary({
					store: library(),
					account,
					clearVoiceAudio: () => voiceCache.clear(),
					...(last?.status === "synced" ? { server: last.server } : {}),
				}).catch(() => "unreachable" as const);
	if (removed === "unreachable" || removed === "audio_stuck") void startOver();
	return removed;
}

/** The sign-out did not happen: Sync runs on, and brings back what was removed. */
export async function resumeSync(): Promise<SyncGate> {
	await library().endSignOut();
	return restartSync();
}

function startOver(): Promise<SyncGate> {
	controller?.stop();
	disconnect?.();
	controller = undefined;
	disconnect = undefined;
	return startSync();
}
