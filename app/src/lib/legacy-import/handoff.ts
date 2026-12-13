import { type ImportDeps, importLegacy } from "./import.ts";
import { loadLegacyState, saveLegacyState } from "./state.ts";
import type { LegacyImportResult, LegacyPayload } from "./types.ts";

/** The exact 1.x pages.dev origin allowed to hand off a Library to `/move`. */
export const PAGES_DEV_ORIGIN = "https://speeedy.pages.dev";

/** Where a reader starts the Move: the 1.x build shows its one-click screen on `?move`. */
export const PAGES_DEV_MOVE_URL = `${PAGES_DEV_ORIGIN}/?move`;

export const HANDOFF_VERSION = 1 as const;

export type HandoffReadyMessage = {
	type: "speeedy:move:ready";
	version: typeof HANDOFF_VERSION;
};

export type HandoffPayloadMessage = {
	type: "speeedy:move:payload";
	version: typeof HANDOFF_VERSION;
	payload: LegacyPayload;
};

export type HandoffDoneMessage = {
	type: "speeedy:move:done";
	version: typeof HANDOFF_VERSION;
	imported: number;
	duplicate: number;
	skipped: number;
};

export type HandoffErrorMessage = {
	type: "speeedy:move:error";
	version: typeof HANDOFF_VERSION;
	reason: "invalid-payload" | "import-failed";
};

export type HandoffStatus =
	| { state: "standalone" }
	| { state: "waiting" }
	| { state: "importing" }
	| { state: "done"; result: LegacyImportResult }
	| { state: "error"; reason: "invalid-payload" | "import-failed" };

export type MessageSourceLike = {
	postMessage: (message: unknown, targetOrigin: string) => void;
};

export type HandoffWindowLike = {
	opener: MessageSourceLike | null;
	addEventListener: (
		type: "message",
		listener: (event: {
			origin: string;
			source: unknown;
			data: unknown;
		}) => void,
	) => void;
	removeEventListener: (
		type: "message",
		listener: (event: {
			origin: string;
			source: unknown;
			data: unknown;
		}) => void,
	) => void;
};

/** Validate the untrusted payload received from pages.dev before handing it to `importLegacy`. */
export function parseHandoffPayload(data: unknown): LegacyPayload | null {
	if (!data || typeof data !== "object") return null;
	const msg = data as Record<string, unknown>;
	if (msg.type !== "speeedy:move:payload" || msg.version !== HANDOFF_VERSION)
		return null;
	if (!msg.payload || typeof msg.payload !== "object") return null;
	const raw = msg.payload as Record<string, unknown>;
	if (!Array.isArray(raw.documents)) return null;
	const lastDocumentId =
		typeof raw.lastDocumentId === "string" && raw.lastDocumentId !== ""
			? raw.lastDocumentId
			: null;
	return {
		documents: raw.documents,
		profile: raw.profile ?? null,
		lastDocumentId,
	};
}

export type StartHandoffOptions = {
	win: HandoffWindowLike;
	deps: ImportDeps;
	/** Exact origin allowed to send the Library. Defaults to `https://speeedy.pages.dev`. */
	allowedOrigin?: string;
	onStatus?: (status: HandoffStatus) => void;
};

/**
 * Listen for a single `pages.dev` Library handoff over `postMessage` and import it through
 * the 1.x import rules (`importLegacy`). Rejects messages from any other origin or window.
 * Returns a cleanup function to detach the listener.
 */
export function startHandoffReceiver(options: StartHandoffOptions): () => void {
	const allowedOrigin = options.allowedOrigin ?? PAGES_DEV_ORIGIN;
	const { win, deps, onStatus } = options;
	const opener = win.opener;

	if (!opener) {
		onStatus?.({ state: "standalone" });
		return () => {};
	}

	let handled = false;
	const post = (
		message: HandoffReadyMessage | HandoffDoneMessage | HandoffErrorMessage,
	) => {
		try {
			opener.postMessage(message, allowedOrigin);
		} catch {
			// Opener closed or unreachable; the receiver still finishes locally.
		}
	};

	const onMessage = (event: {
		origin: string;
		source: unknown;
		data: unknown;
	}) => {
		if (handled) return;
		// Accept messages only from the exact expected origin and the opener window.
		if (event.origin !== allowedOrigin) return;
		if (event.source !== opener) return;

		const raw = event.data as { type?: unknown } | null;
		if (!raw || typeof raw !== "object" || raw.type !== "speeedy:move:payload")
			return;

		handled = true;
		win.removeEventListener("message", onMessage);

		const payload = parseHandoffPayload(event.data);
		if (!payload) {
			onStatus?.({ state: "error", reason: "invalid-payload" });
			post({
				type: "speeedy:move:error",
				version: HANDOFF_VERSION,
				reason: "invalid-payload",
			});
			return;
		}

		onStatus?.({ state: "importing" });
		void (async () => {
			try {
				const result = await importLegacy(payload, deps);
				const prev = loadLegacyState(deps.storage);
				const brought = result.documents.imported + result.documents.duplicate;
				saveLegacyState(deps.storage, {
					checked: true,
					found: prev.found || brought > 0 || result.settingsCarried,
					brought: Math.max(prev.brought, brought),
					dismissed: prev.dismissed,
				});
				onStatus?.({ state: "done", result });
				post({
					type: "speeedy:move:done",
					version: HANDOFF_VERSION,
					imported: result.documents.imported,
					duplicate: result.documents.duplicate,
					skipped: result.documents.skipped,
				});
			} catch {
				onStatus?.({ state: "error", reason: "import-failed" });
				post({
					type: "speeedy:move:error",
					version: HANDOFF_VERSION,
					reason: "import-failed",
				});
			}
		})();
	};

	win.addEventListener("message", onMessage);
	onStatus?.({ state: "waiting" });
	post({ type: "speeedy:move:ready", version: HANDOFF_VERSION });

	return () => {
		win.removeEventListener("message", onMessage);
	};
}
