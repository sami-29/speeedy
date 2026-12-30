import { isRecord, readJson, writeJson } from "../device-storage.ts";
import { WPM_MAX, WPM_MIN } from "../reader/wpm.ts";
import { LibraryError, type LibraryStore } from "./store.ts";

/**
 * Text Speeds waiting for IndexedDB, by document ID. A slider drag makes many changes a
 * second, so the Library is written once the drag settles; a write to IndexedDB cannot finish
 * once the page is gone, so each change is put here first (as `pending-position.ts` does for
 * a Position) and taken back into the Library on the next visit. Each text has its own entry,
 * so two tabs on two texts never drop each other's. It holds IDs and speeds, no text.
 */
export const PENDING_SPEEDS_KEY = "speeedy.pending-speeds";

/** How long the speed has to stay put before the Library is written. */
const SETTLE_MS = 500;

type PendingSpeed = {
	wpm: number | null;
	/** When the reader set it, in ms since the epoch. */
	at: number;
	/** The text it was set in, so it lands there if Sync moved that text to another ID. */
	contentHash?: string;
};

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const isPending = (value: unknown): value is PendingSpeed =>
	isRecord(value) &&
	(value.wpm === null ||
		(typeof value.wpm === "number" &&
			Number.isInteger(value.wpm) &&
			value.wpm >= WPM_MIN &&
			value.wpm <= WPM_MAX)) &&
	typeof value.at === "number" &&
	Number.isFinite(value.at) &&
	(value.contentHash === undefined || typeof value.contentHash === "string");

function readPending(
	storage: KeyValueStore | undefined,
): Record<string, PendingSpeed> {
	const value = readJson(storage, PENDING_SPEEDS_KEY);
	if (!isRecord(value)) return {};
	return Object.fromEntries(
		Object.entries(value).filter((entry): entry is [string, PendingSpeed] =>
			isPending(entry[1]),
		),
	);
}

function writePending(
	storage: KeyValueStore | undefined,
	pending: Record<string, PendingSpeed>,
) {
	if (Object.keys(pending).length > 0) {
		writeJson(storage, PENDING_SPEEDS_KEY, pending);
		return;
	}
	try {
		storage?.removeItem(PENDING_SPEEDS_KEY);
	} catch {
		// Storage blocked: nothing was kept.
	}
}

/** The Library has the speed set at `at` for `id`: unless a newer one is waiting, it is done. */
function release(storage: KeyValueStore | undefined, id: string, at?: number) {
	const pending = readPending(storage);
	const held = pending[id];
	if (held && (at === undefined || held.at === at)) {
		delete pending[id];
		writePending(storage, pending);
	}
}

export type TextSpeedSaverOptions = {
	id: string;
	contentHash?: string;
	storage: KeyValueStore | undefined;
	/** Writes the speed with the time the reader set it. A failure is dropped: it stays waiting. */
	save: (wpm: number | null, changedAt: number) => Promise<unknown>;
	now?: () => number;
};

export type TextSpeedSaver = {
	/** The reader set the open text's speed (null: it follows the Usual Speed again). */
	set(wpm: number | null): void;
	/** Write what is waiting now. */
	flush(): void;
	/** Write what is waiting and stop. */
	dispose(): void;
};

/** Keeps one open text's speed: on the device at once, in the Library once it settles. */
export function createTextSpeedSaver(
	options: TextSpeedSaverOptions,
): TextSpeedSaver {
	const { id, contentHash, storage } = options;
	const now = options.now ?? Date.now;
	let last = 0;
	let waiting: PendingSpeed | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const flush = () => {
		clearTimeout(timer);
		timer = undefined;
		const next = waiting;
		waiting = undefined;
		if (!next) return;
		options
			.save(next.wpm, next.at)
			.then(() => release(storage, id, next.at))
			.catch(() => undefined);
	};
	const onHide = () => {
		if (document.visibilityState === "hidden") flush();
	};
	window.addEventListener("pagehide", flush);
	document.addEventListener("visibilitychange", onHide);

	return {
		set(wpm) {
			// Two changes in one millisecond must still tell apart.
			last = Math.max(now(), last + 1);
			waiting = {
				wpm,
				at: last,
				...(contentHash === undefined ? {} : { contentHash }),
			};
			writePending(storage, { ...readPending(storage), [id]: waiting });
			clearTimeout(timer);
			timer = setTimeout(flush, SETTLE_MS);
		},
		flush,
		dispose() {
			flush();
			window.removeEventListener("pagehide", flush);
			document.removeEventListener("visibilitychange", onHide);
		},
	};
}

/**
 * Take back into the Library the Text Speeds the last page left waiting, unless the Library
 * already holds a later change. A missing document drops its speed.
 */
export async function recoverPendingSpeeds(
	storage: KeyValueStore | undefined,
	store: Pick<LibraryStore, "setTextSpeed">,
): Promise<void> {
	const pending = readPending(storage);
	if (Object.keys(pending).length === 0) {
		// Nothing readable: a damaged entry goes with it.
		writePending(storage, {});
		return;
	}
	for (const [id, speed] of Object.entries(pending)) {
		try {
			await store.setTextSpeed(id, speed.wpm, speed.contentHash, {
				changedAt: speed.at,
			});
			release(storage, id, speed.at);
		} catch (error) {
			if (
				error instanceof LibraryError &&
				(error.code === "not-found" || error.code === "invalid-argument")
			)
				release(storage, id, speed.at);
			// Otherwise the Library is out of reach: it stays waiting for the next visit.
		}
	}
}
