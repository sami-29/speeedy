import { readJson, writeJson } from "../device-storage.ts";
import { quizLanguage } from "./passage-text.ts";

/** Whether "Hide AI features" is on: every AI control is left out on this device. */
export const AI_HIDDEN_KEY = "speeedy.ai.hidden";
/** Whether hiding AI failed to withdraw permission on the server and still needs a retry. */
export const AI_WITHDRAW_PENDING_KEY = "speeedy.ai.withdrawPending";

const PERMISSION_CHANNEL = "speeedy.ai.permission";
const permissionListeners = new Set<() => void>();
let permissionChannel: BroadcastChannel | undefined;

function openPermissionChannel(): BroadcastChannel | undefined {
	if (
		permissionChannel === undefined &&
		typeof BroadcastChannel !== "undefined"
	) {
		permissionChannel = new BroadcastChannel(PERMISSION_CHANNEL);
		permissionChannel.onmessage = notifyPermissionChange;
		(permissionChannel as { unref?: () => void }).unref?.();
	}
	return permissionChannel;
}

function notifyPermissionChange() {
	for (const listener of [...permissionListeners]) listener();
}

/** Tells this tab and other open tabs that the Account's AI permission changed. */
export function aiPermissionChanged(): void {
	notifyPermissionChange();
	openPermissionChannel()?.postMessage("changed");
}

/** Runs `listener` whenever AI permission changes in this tab or another. */
export function onAiPermissionChange(listener: () => void): () => void {
	openPermissionChannel();
	permissionListeners.add(listener);
	return () => permissionListeners.delete(listener);
}

export function loadAiHidden(
	storage: Pick<Storage, "getItem"> | undefined,
): boolean {
	return readJson(storage, AI_HIDDEN_KEY) === true;
}

/**
 * Keep the device-only "Hide AI features" choice. Server-side permission is withdrawn
 * separately through `withdrawAiPermission` (the retired `speeedy.ai.consent` key is ignored).
 */
export function saveAiHidden(
	storage: Pick<Storage, "setItem"> | undefined,
	hidden: boolean,
): void {
	writeJson(storage, AI_HIDDEN_KEY, hidden);
}

export function loadAiWithdrawPending(
	storage: Pick<Storage, "getItem"> | undefined,
): boolean {
	return readJson(storage, AI_WITHDRAW_PENDING_KEY) === true;
}

export function saveAiWithdrawPending(
	storage: Pick<Storage, "setItem"> | undefined,
	pending: boolean,
): void {
	writeJson(storage, AI_WITHDRAW_PENDING_KEY, pending);
}

/** Whether the Quiz me choice is shown: a language AI supports, and AI not hidden. */
export function quizOffered(language: string, hidden: boolean): boolean {
	return !hidden && quizLanguage(language) !== undefined;
}
